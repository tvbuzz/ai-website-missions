# Old site

Most clients come with a site already. This tool reads it, drafts the facts part of their brief from it, and plans the move: every old address gets a page of the new site to go to, with a redirect (permanent, but for an old temporary one to another site, which stays temporary), so that what search engines and other sites knew of the old address carries over.

It is a module of its own. It imports from `core/` (the brief's schema), `check/` (the robots reader and the local server) and `brief-chat/` (the site-folder writer, for the sample only), and changes none of their files.

```
node bin/old-site.js crawl <https address> --out <folder> [--delay-ms 1000] [--max-pages 3000]
node bin/old-site.js reread <folder>                          # the kept pages, read again by this version of the reader; asks the site nothing
node bin/old-site.js facts <folder>                           # facts.json and facts.md: the drafted facts, each marked to confirm
node bin/old-site.js map <folder> --site <site folder | built folder> [--form-path /api/lead]
node bin/old-site.js join <folder> --site <site folder>       # the map's rules into the site folder's site.json, for its own build
node bin/old-site.js confirm <folder> --answers <file> --by <stakeholder id> [--out <file>]
node bin/old-site.js carry <folder> --site <site folder> [--topic <slug>]
node bin/old-site.js sample <folder> --out <site folder> [--brief-only]
node bin/old-site.js prospect <https address> --out <folder> [--reading <folder>] [--old-scores <file>]   # a one-page report for a prospect
npm test                                                      # from this folder; also SKIP_RUNTIME_TESTS=1, which it never needs
```

A reading of a real client's site holds their words and their customers' names. Keep its folder outside this repository: the repository is public.

## Reading the old site (`crawl`)

One request at a time, with a pause between requests (a second by default, longer if the robots file asks for it), and a user agent that names the tool and nothing about who runs it. The robots file is read first and kept to. Then the sitemaps, then every page the home page leads to by links, and every address the sitemaps list. The site is one site on both its host names (with and without "www") and on any host the start address redirects to, unless that redirect leaves https, or leaves the public web for this machine, a private name or an address by number: such a redirect is not followed, and the reading says so (`site.refused`). Only the start address's host and its twin are the old site's own (`site.hosts`); another domain the start address redirected to is read as the site, but kept apart (`site.movedHosts`), since a redirect can lead to another business's site: the journey routes such a host to the new site only once a person confirms it is the client's. A public name that leads to a private address is not looked up. A reading stops after three hours, whatever is left (`timedOut`), and each page and sitemap is read in time that grows with its length alone.

No redirect is followed blindly: each answer is kept as it came (a page with its words, headings, links, pictures and data; a file with its type and length; a redirect with where it pointed; a 404). Pages are kept compressed beside the reading, so that a better reader can read them again (`reread`) without asking the site anything.

Its last line says how many addresses it found (by the sitemaps and by links), how many requests it made, how many pages it read, and how long it took; `crawl.json` keeps how many addresses the sitemaps list.

## The facts (`facts`)

Who the business is (name, legal name, one line, a fuller description, where it is, since when, its profiles), what it sells, the people it names, how to reach it, what it costs, what happens first, and the evidence it shows (figures, customers' words, customers named, memberships and awards). Each fact carries the words of the page it was drawn from, that page's address, the rule that found it, and the mark "From your old site, please confirm". A fact the site states two ways (two legal names, three founding years, two email addresses) is drafted once, with a note that names the others. What no rule finds is listed as missing, never guessed. Taste (what they like and dislike) is not drawn at all.

Every line of evidence is drafted as `confirm_first`: a public build shows none of it, and refuses page words that state it, until someone at the client confirms it; a draft shows it marked as waiting (in the home page's proof and in `llms.txt`).

`confirm` takes their answers (`"confirm"`, `"drop"`, or `{ "correct": ... }` for each fact) and gives the brief's parts, each as their word, with who said so and when. A fact with no answer is left out, never taken as a yes. The parts are checked against the brief's schema. A fact's id comes from what it says and where it was read, not from its place in the list, so answers still name the same facts after a fresh reading; a fact that changed is new, and its old answer is listed as unknown.

## The move (`map`, `join`)

`map` reads the new site (a built folder, or a site folder, which it builds as a draft in a temporary folder) and sends each old address to a page of it:

1. The old address is taken to its old page first: through the old site's own redirects, its canonical link, and copies of the same words at another address.
2. The same address written the new site's way (a closing slash, no `index.html`, no file ending, small letters) is the same page, if the new site has it.
3. Otherwise by what the old page is: the home page, about, contact, the feed, a listing of articles, a topic, an article (matched by its title to the new articles, then to other pages), a service or other page (matched by title, at a score of 0.6 or more).
4. What has no page of its own goes to the nearest section above it that has one; a file goes where the page that linked to it goes; anything else goes to the home page.
5. What was dead on the old site, or only a tool (a search, a log-in, a print view), gets no rule: the new site's 404 page answers it.

It writes `map.json` (every address, where it goes and why), `map.md` (the same for a person), `redirects.json` and `_redirects` (one line per rule: `/old /new 301`, or `302` for an old temporary redirect to another site). It then serves the new site here with the rules added and asks for every old path: each must answer with its planned redirect to a page that answers 200, or 200 itself where the address stays. `join` writes the rules into the site folder's `site.json`, so that the generator's own build writes the same `_redirects` into its `public/` folder, where the go-live Worker serves it.

### What the redirect file cannot do

- **Queries.** A static `_redirects` file matches the path only. Addresses that differ only after "?" share one rule; the map names the ones that land somewhere less precise because of it. Sending each to its own page needs a route in the Worker.
- **410.** The file has no "gone for good". An address with no rule gets the 404 page.
- **Patterns.** In the file `*` matches any path and `:name` any part of one, so an old address that holds either gets no rule: `/* / 301` would send every address, the new home page too, round and round. An old redirect to another site keeps its kind: a temporary one (302, 303, 307) becomes a 302, not a permanent 301.
- **Limits.** 2,000 static rules, 100 with a wildcard, 1,000 characters a line. The map counts its rules against them.
- **Both host names.** The rules hold on whichever host serves the new site. The old "www" host (or the bare one) must be routed to the same Worker at go-live, or its addresses break. The journey does this: it attaches both to the site's Worker once the site is live (`attachHosts` in the go-live module), and sends every host but the canonical one (the new site's own) on to the same path there, by a redirect rule in the host's zone. The file itself cannot send one host to the other, since it matches paths only; the redirect rule runs before the site, and the file then takes the old path on from the canonical host.
- **Letter case.** Rules match the path as written. An old address that differs from another only in capitals is mapped, but whether the host matches it in capitals was not tested.

## Into a client's own site (`into-site`)

`foldIntoSite(siteDir, { crawl, facts, keep })` carries a reading into a client's site folder, as written from their brief. A fact goes in only where the client left the place empty: what they said always wins, and the answer lists what was kept so. Each fact that goes in waits in `site.json`'s `unconfirmed`, with its place in the brief (`field`) and the page it came from (`source`); a line of proof joins the brief's proof as `confirm_first`, with `source_url`. The review lists each to confirm, correct or drop, and a build to publish stops while any waits. Where a line of the client's own proof, cleared to show, states a drafted fact whole, in its sense (their "Trading since 1998" beside a drafted founding year 1998; an award's "1998" is no such line), the answer says so (`stated_by`, the lines' ids) and `provenance.sources` says it of that page: the review then shows that fact as confirmed by their own line and asks nothing, while the entry stays for the day their line waits again. `keep` is `articles` (the default), `all` (the other pages of words too, at their old addresses) or `none`. Whenever something is carried, a site index page (`/site-index/`) is written and named in `site.json`'s `site_index`, and every footer links it; the core lists on it, at each build, every page of the site that is no article, list or topic, by section, and any page that nothing else reaches (core 0.20.0). So a carried page, and an offer page the menu misses, is never reached by nothing. Folded twice, nothing is added twice.

`mapIntoSite(siteDir, crawl, { previous })` writes the redirects into `site.json`, after checking each against a draft build of the site; `previous` names the rules it wrote before, which are taken out first. The journey's conductor calls both before round 1, and the second again on the approved site before it goes live.

## The sample (`sample`)

A test site folder from a reading, to see whether the generator takes what the old site gave and how the move scores. The brief is an invented test brief with the drafted company, offers, buying and proof put in (still unconfirmed, and said so in its provenance); the words of the pages are the old site's own: about, contact, a page per offer at its old address, the articles of its main article folder (`carry`), and with no `--brief-only` every other page of words at its old address. Its facts are unconfirmed, so it builds only as a draft. The `--out` folder is emptied first, so it must be missing, empty, or a sample written before:

```
node bin/old-site.js sample <reading> --out <site folder>
node bin/old-site.js map <reading> --site <site folder>
node bin/old-site.js join <reading> --site <site folder>
node ../bin/build.js <site folder> --out <built folder> --draft
node ../bin/scorecard.js sample=<built folder>
```

Never publish a sample: it is a client's words in a test brief.

## The prospect report (`prospect`)

One command, from a site's address to a one-page report that a prospect can read before signing up:

```
node bin/old-site.js prospect <https address> --out <folder>
node bin/old-site.js prospect <https address> --out <folder> --reading <folder> [--old-scores <scorecard json>]
node bin/old-site.js prospect --test-site --out <folder>        # the invented old site of the tests, served here
```

It reads the site (or takes a reading made before, with `--reading`), drafts the facts, writes the sample site and builds it as a draft, maps and checks every old address, scores the old site (live, or from a saved scorecard with `--old-scores`) and the draft (served here) with the project's scorecard, and places the answers to the assistant test's buyer questions on each site. It writes `report.md`, and beside it every file the report draws on: `run.json` (each step's time, the counts, and the file each figure comes from), `facts.json` and `facts.md`, `map.json` and `map.md`, `_redirects`, `scorecard-old.json`, `scorecard-draft.json` and `scorecard.md`, `answers.json`, the draft's site folder and its build. `--runs` and `--speed-pages` set the speed measurement (3 and 6, as the scorecard's own defaults).

What the report says, and how:

- **Scores.** Both sites by the same scorecard. A draft is locked against search engines until the client confirms its facts, so its links score is held down: the report says how many of the points lost are the lock's, from the scorecard's own count, and names any other loss. A live old site's speed is measured over the network, the draft's on this machine: the report says so beside the speed.
- **Old addresses.** How many keep a page of their own, go to a section or the home page, or get no rule (dead already, still answered but with an address no rule can hold, or, in a reading cut short, never asked for), how many rules are kept temporary, and how many answered as planned when asked of the draft served here.
- **What an assistant could find.** For each of the assistant test's buyer questions (`check/assistant/questions/sample.json`, bar the three that a site should not answer), the facts drafted from the old site are looked for in each site's pages, read as a web fetch hands them over (title, description, words, email and telephone links; not structured data in scripts), by the same reader on both sides. An answer sits on the home page or in the site's `/llms.txt` (what an assistant reads first), only on a deeper page, or nowhere; where nothing was drafted (who the business is for, what sets it apart), there is nothing to look for. Every fact is shown as unconfirmed. No assistant is asked: this costs nothing and calls no outside model. The paid assistant test is the way to see what an assistant actually answers.
- **A reading that did not see the whole site.** When the reading refused a redirect of the start address (from https to plain http, say: it keeps refusing those), or stopped at its time limit (`--max-minutes`, 180 by default) or its cap on addresses asked for, before asking for every address it knew of, both reports say so first, under "Read this first": the redirect and where it pointed, a home page that answered no page, or the limit, with the pages read and the addresses left unasked; and that the facts, the draft, the old addresses and the answers cover only the pages read. Addresses known but never asked for are counted apart, not as dead (`map.json`'s `unasked`). When no page could be read at all, or the pages read give no name, one-line description or offer, the run writes no report: it stops with an error that names the cause (the refused redirect, what the home page answered, or the limit), and `run.json` says the same under `stopped`.
- **Still needed.** The facts to confirm, the parts of a brief the old site does not give, carried pages that no link of the draft reaches yet, and both host names at go-live.

### The designed page (`report.html`)

Beside `report.md`, the run writes the same report as one designed page, for a prospect to read on a phone or a desktop (`src/page.js`). It opens with the largest score gain (and, where they hold, the lighter pages and the answers moved up front), says in the same first screen any score that is lower and how much of it is the draft lock's, sets the four scores (speed, schema, feeds, links) side by side, shows the buyer questions whose answer moves up front on the rebuild and those that move back, the old addresses kept, and what happens next. It computes no figure of its own: every number on it is one that `report.md` gives, or a fact drawn from the old site and shown whole (the test checks this). One file, in the product's own look, with no script and nothing loaded from elsewhere, and closed to search engines. To write it again from a run's saved files, reading, scoring and building nothing:

```sh
node bin/old-site.js prospect-page <run folder>
```

The reading of a real business's site, and its report, hold its words: keep them outside this repository.

## Known limits

- Links and pictures inside a carried page are not carried: its words are. In a sample, a carried page that the new site's menus do not reach has no link to it until someone adds one; carried into a client's site (`into-site`), it is listed on the site index page, by the core, at each build.
- Article authors are carried as the team, not as the person who signed them.
- A page that only a script draws (an app, a demo screen) is read as its served HTML: often a shell with little text, which then maps by title or to its section.
- A title match below 0.6 is not taken; the address goes to its section instead. Raise or lower it in `src/map.js`.
- A figure in a line of its own ("98% of reports within 5 days") is drafted as evidence only from the home and about pages.
- An address on a host other than the site's two is not read, and not mapped.

## Tests

`test/fixtures/legacy-site.js` is an invented, messy small-business site (a surveying practice in a made-up town): two home addresses, pages behind `index.php?page=`, case variants, `.html` endings, a dead page, a page blocked by robots, a hidden email address, a file, old redirects, tracking tags, and a news section with dated posts. `test/old-site.test.js` crawls it here, checks the drafted facts against the right answers, confirms them, builds a new site, and checks where each of 34 old addresses goes against a table of right answers, then serves it and asks for each.
