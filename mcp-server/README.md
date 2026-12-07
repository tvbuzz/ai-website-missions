# Site control: a client runs their site by talking to an assistant

A client connects an assistant (Claude first, then ChatGPT, then Gemini) to this
server and says what they want: "swap that photo", "write up this blog idea and
post it today". The assistant calls the server's tools; the server changes the
site's content, builds it with the generator, checks it, and makes it public.

It runs on one machine, and it has a hosted form (see "The hosted form"),
built and proven on one machine with stand-ins for Cloudflare. **Nothing here
is deployed, no real assistant account has been connected, and it calls
nothing on Cloudflare or Stripe.** The sample site is invented.

It is a module of its own. It uses the generator in this repository exactly as
it is (`core/` to build, `bin/check.js` to check). Its hosted form adds the
front (`front/`) and publishes through the go-live module (`publisher/`), which
it uses as it is.

## What is built, what is a stand-in, what is missing

| Part | Where | State |
| --- | --- | --- |
| Versioned content store | `src/store.js`, `src/db.js`, `src/bucket.js` | Built on a database and file storage: SQLite and a folder on one machine, D1 and R2 through the front where hosted. |
| The seventeen tools | `src/tools.js`, `src/edits.js`, `src/leads.js` | Built. |
| The Yomli inbox, joined | `src/inbox.js`, `../inbox/`, `front/front.js` | Built and tested on this machine (see "The Yomli inbox, joined"). Not deployed; Yomli has no credentials yet. |
| The door for text (no markup, no script) | `src/text.js` | Built, with the generator's own escaping as a second lock. |
| A photo by web address, or sent from the client's own device through a one-time link | `src/images.js`, `src/uploads.js` | Built (see "The photo"). |
| MCP over HTTP, specification 2026-07-28, and the older handshake | `src/mcp.js` | Built; proven with both reference clients. |
| Sign-in for a remote server | `src/auth.js`, `src/oauth.js`, `src/mail.js` | Built. The client logs in with a code mailed to their address; the mail service is the owner's to choose. What it shares with the brief interview's sign-in (`../brief-chat/`) is one module, `src/oauth.js`, which both import. |
| Preview, publish, take back | `src/publisher.js`, `src/golive.js` | Built. On one machine it copies folders; hosted, the go-live module publishes each site as a Worker of its own. |
| One server process | `src/server.js`, `bin/` | Built, for one machine and in a hosted form: a front, the server's container and a check service (`front/`, `src/hosted.js`, `src/checker.js`). Not deployed. |
| A process of its own for every reading of a text and every build, with a memory, a stack and a time limit | `src/work.js`, `src/work-process.js`, `src/jobs.js`, `src/limits.js` | Built (see "After the third review"). |
| A real assistant | | Claude Code, on one machine, through the real sign-in (see "A real assistant on one machine"). Claude, ChatGPT and Gemini in their own apps: not tried, they need a public address, which means a deploy. |

## Run it

It needs Node 22 and, for the full check and the browser tests, Playwright with
Chromium (the generator's check needs the same).

```sh
npm ci                      # at the repository root: the generator
cd mcp-server && npm ci
npm test                    # 254 tests, about twenty minutes

node bin/seed.js  --data ./data --site larkfield --account acct-1 --timezone Europe/London --live
node bin/serve.js --data ./data                    # http://localhost:8787/mcp
node bin/token.js direct --data ./data --account acct-1 --site larkfield   # a token for a local trial
```

The server ends by itself in one case only: with exit code 70, after a fault
that nothing in it handled (see "The rules it keeps"). Run it under something
that starts it again.

At its start the server prints the limits it holds a text, a site, a request
and a caller to. Each has a figure of its own unless the start command gives
another (why each figure is what it is: "Limits on what one request and one
caller cost"):

```sh
node bin/serve.js --data ./data --limit work-memory=96 --limit work-at-once=1
```

| `--limit` | Unless told otherwise | What it bounds |
| --- | --- | --- |
| `work-memory` | 128 MB | the JavaScript heap of one work process, in which a text is read and a site built |
| `work-stack` | 984 KB | the call stack of one work process |
| `work-seconds` | 15 | how long one work process may run, its start included |
| `inbox-seconds` | 120 | how long one job of the Yomli inbox may run in a work process: the articles written in, each tried in a build, and the site built to publish |
| `work-at-once` | 2 | how many work processes run at the same time, over all sites |
| `work-waiting` | 8 | how many requests of one site may wait for a work process; one more is refused at once. A site's changes first wait one at a time in a line of their own of the same length, so up to about twice as many changes of one site can be waiting |
| `read-seconds` | 2 | how long the Markdown library may take to read one text |
| `table-cells` | 10,000 | the cells of all tables in one text, columns times rows |
| `nesting` | 32 | how deep one line of a text may be nested |
| `built-size` | 16 MB | the pages and feeds one site may be built into; a site already over it may still be made smaller |
| `request-seconds` | 30 | how long one request may take to arrive, its body included |
| `bodies-held` | 64 MB | the request bodies held at once while they arrive; one caller may hold an eighth |
| `bodies-unsigned` | 8 MB | of those, the most that callers with no sign-in may hold together; the rest is kept for signed-in callers |
| `connections` | 1,024 | connections open at once |
| `signin-per-minute` | 30 | requests from one address a minute that begin or go on with a sign-in, or register an assistant |
| `machine-per-minute` | 600 | requests from one address a minute that register an assistant or ask for a token (an assistant's servers speak for many people) |
| `signins-per-address` | 20 | sign-ins under way at once from one address |
| `mail-per-address` | 5 | sign-in codes mailed to one address an hour |
| `mail-per-minute` | 60 | sign-in codes the server is asked for a minute, mailed or not, to all addresses |
| `signins-pending` | 20,000 | sign-ins under way at once from all addresses |
| `clients-unused` | 1,000 | assistants on record that hold no grant; the oldest go first |
| `log-unsigned` | 60 | log lines a minute for requests with no sign-in, from one address |
| `log-unsigned-all` | 600 | the same, from all addresses together |
| `log-size` | 16 MB | the log, before it is set aside as `server.log.1` and begun anew |
| `previews-waiting` | 8 | previews of all sites that may wait for the check; one more is refused at once |

A figure that is no number, or out of its range, stops the start with exit
code 2. One server runs on one data folder: at its start it clears
`./data/work`, where the work processes keep their scratch files.

`./data` holds everything: the sites, the sign-in records, the builds (git
leaves that folder alone). The live copy of a site is then at
`http://live-larkfield.localhost:8787/`, and each preview at an address of its
own that cannot be guessed.

Any MCP client that sends the token as a bearer header can now use the tools.
To try them by hand, with the server running, the command that the measure
gave its helpers will do. It reads the server's address, the token and the
name of a file for its transcript from a small file:

```sh
node bin/token.js direct --data ./data --account acct-1 --site larkfield > data/token.txt
node -e "fs.writeFileSync('data/session.json', JSON.stringify({ url: 'http://localhost:8787/mcp', token: fs.readFileSync('data/token.txt', 'utf8').trim(), transcript: 'data/transcript.jsonl' }))"
node eval/cli.js --session data/session.json tools
node eval/cli.js --session data/session.json call edit_page '{"path":"/","headline":"Know where your building wastes energy"}'
node eval/cli.js --session data/session.json call preview          # builds and checks: about 20 seconds
node eval/cli.js --session data/session.json call publish '{"version":2}'
```

## The tools

| Tool | What it does | Marks |
| --- | --- | --- |
| `get_site` | The whole site at a glance: pages, posts, menu, contact details, what is live | read-only |
| `get_page`, `get_post` | The words of one page or post | read-only |
| `list_images` | The picture library and where each picture is shown | read-only |
| `find_text` | Where a word or phrase appears | read-only |
| `get_history` | The versions: what changed, when, by whom, through which assistant | read-only |
| `leads_by_source` | The site's enquiries of a time, counted by what brought them (campaign, search, social, an AI assistant, another site, direct), or by campaign, landing page, form page or offer; the newest few of each; names and addresses only when asked; never a message | read-only |
| `edit_page` | Change, add, remove or restore a page; the home page's sections | writes the draft |
| `save_post` | Write, change or remove a post | writes the draft |
| `swap_image` | Replace a picture, or add one, from a web address, an upload or the library; with page "/" and no picture named, put a photo in as the home page's main picture, empty space or not (`edit_page` takes it out) | writes the draft, open-world |
| `request_upload` | A one-time link where the client sends a photo from their own phone or computer | writes (a link), not destructive |
| `update_settings` | Contact details, menu, footer, people, topics, form wording | writes the draft |
| `preview` | Build the draft, run the generator's check, return a version number, a private address, what differs from live, and the check's result | writes (a build), not destructive |
| `publish` | Make one previewed version public | destructive, open-world |
| `release_articles` | The client's yes to articles that wait for it, from Yomli or from an expert's feed: they go live within minutes, or with the next publish where the draft holds unpublished changes | destructive, open-world |
| `set_article_feed` | Set, change, stop or look at the feed (RSS, Atom or JSON Feed) of one of the site's experts: each new article it brings goes live, or waits for the client's yes where that expert's own setting asks for it, else where the site's does | destructive, open-world |
| `undo` | A new version equal to an older one; with `make_live`, the live site goes back too | destructive, open-world |

Two departures from the plan, both on purpose. `publish` and `undo` carry the
destructive and open-world marks, although nothing is ever deleted: they are
the two acts that change what the public sees, and the marks say so to the
assistant's app. An app can use them to decide when to ask the client first.
Whether it asks depends on the client's own settings and their organization's,
so the marks invite that question and do not make it; the server does not rest
on it. And there is a thirteenth tool, `find_text`, because "is the old number
gone everywhere?" needs it. `release_articles` came with the Yomli inbox, and
`request_upload` after the first real assistant was tried (see "The photo"),
and `leads_by_source` with the record of what brought each enquiry, and
`set_article_feed` with the inbox's feed pickup (../inbox/README.md, "Articles
from a feed"): seventeen in all.

## The rules it keeps

- **The site comes from the token.** No tool takes a site as an argument, and
  nothing in a request can name one. `test/tenancy.test.js` tries paths, slugs,
  image names, headers, query strings and protocol fields with one site's token
  against another site: nothing is read and nothing changes.
- **Draft, preview, publish.** Every write makes a new numbered version of the
  draft and changes nothing a visitor sees. `preview` builds that version and
  runs the generator's check on every page in a browser. `publish` takes only a
  version number that `preview` returned, and only if its check passed. If the
  check cannot run, the answer is "not passed".
- **Nothing is deleted.** Undo makes a new version with an older version's
  content. A removed page stays in the earlier versions and can be restored.
- **Each version says who made it**: the account, the assistant (as the sign-in
  named it and as it names itself), the tool, and one sentence on what changed.
- **Words in, never markup.** Text is taken as plain fields or Markdown. HTML,
  script, handlers, script addresses, and tags written loosely enough to slip
  past a Markdown reader are refused before anything is stored
  (`test/hostile.test.js`: 428 refusals, over 63 text fields and 10 address
  fields; its first test shows that each of those calls is taken when the text
  in it is honest, so that a refusal is the text's doing). That door is the
  first lock. The second is the generator, which escapes what it is given:
  eleven kinds of markup written straight into the store, past the tools, ran no
  script when the built pages were opened in Chromium with the page's security
  header switched off (`test/browser.test.js`).
- **The second lock has one known gap at this commit.** The generator's
  Markdown reader prints text as it stands after a literal `<kbd>`, `<code>`,
  `<pre>` or `<script>` tag, so `<code> <img/src=x/onerror=...>` in a content
  file comes out as a live tag. The generator's own mend (pull request 3)
  closes it. Until then only the door stands between that and a page, so
  `test/hostile.test.js` tries 1,008 ways of writing such an opening through
  `save_post`: 989 are refused, 19 are honest text (a tag inside a code
  sample, an entity), and no built page holds a live tag from any of them.
- **An edit changes content and settings, never the design**: not the styles,
  not the layout, not where forms are sent, not trackers, not forwarding rules.
- **No request that was found ends the server.** All sites are served by one
  process, so an error that nothing listens for, a promise that nothing
  handles, or memory used up by one call would take every client's site down.
  `test/stays-up.test.js` starts the server as it is started for real and
  tries each way that was found (see "After the first review", "After the
  second review" and "After the third review").
- **The Markdown library and the generator are never loaded in the server's
  own process.** Both can need far more memory and time than a text is long,
  in forms that three reviews found one after the other. So every request
  that reads a text with the library or builds a site hands that work to a
  process of its own, one a request, which is started with a memory limit, a
  stack limit and a time limit; one reading in it is held to `read-seconds`
  as well. (The server still reads each file's front matter, and searches the
  texts for `find_text`: both take time in step with what is stored. The full
  check behind a preview builds the site again in a process of its own
  without these limits: see "The full check".) A text that runs one of them out fails its own
  request with a plain refusal. Nothing of it is stored, because a work
  process stores nothing: the server makes a version only from an answer that
  says the change is good. The server and every other site go on
  (`src/work.js`; `test/work.test.js` and `test/stays-up.test.js`).
- **A text is bounded four times, and a site once.** A text may be 60,000
  characters long as it is sent. The addresses and titles of its links and
  images, counted at every place they are used, may come to no more than
  that: a link named once and used a thousand times is built a thousand times
  over. Its tables may have 10,000 cells in all, columns times rows, because
  every row is filled up to the width of the first line however short it is
  written. And one line may nest 32 levels deep, counting its quote marks, its
  list marks and the indentation in front of them. The pages and feeds of a
  whole site, as built, may take 16 MB (the sample site takes less than
  1 MB). A change that would pass a limit is not saved. These counts are
  cheap and come first; they are not what the server's safety rests on, which
  is the rule above.
- **A fault nobody foresaw ends the process, in order.** The start command
  has a last guard for an error that nothing listens for and a promise that
  nothing handles. It writes the fault to the log and the output, takes no
  new request, lets the answers under way go out (for `--grace` seconds, 5
  unless told otherwise), and ends the process with exit code 70. It does
  not go on, because after such a fault a piece of work may never finish,
  and whatever waits behind it would wait for ever in a server that looks
  alive. Whatever runs `bin/serve.js` has to start it again on that code;
  nothing in this module does that yet.

## Sign-in

Built, to the authorization part of the MCP specification:

- the server's metadata as a protected resource, and a `401` with a pointer to
  it for a caller without a token; `403` with the missing right when a token
  may not do something;
- the authorization-code flow with PKCE (S256 only) and the `resource`
  parameter; the issuer is named in the answer, and both reference clients walk
  the whole flow in the tests;
- an assistant identifies itself by its published identity document, or by
  dynamic registration for those that still use it, or by a client ID and
  secret the studio makes (`bin/token.js client`, also `--hosted`) for those set
  up by hand (Gemini Enterprise; the Gemini app without registration);
- at the token endpoint, a public client proves itself by PKCE alone (Claude,
  the Gemini CLI); one with a secret sends it by HTTP Basic or in the form; one
  known by its identity document may sign a short assertion with keys the
  document names (`private_key_jwt`, as ChatGPT may), each assertion taken once
  (`src/client-auth.js`; tables in `migrations/0005_client_auth.sql`);
- the authorization server's metadata also answers at the addresses that put
  `/mcp` in, for clients that look there first;
- a consent page where the client sees which assistant asks, for which site,
  and can leave "publish" unticked;
- access tokens of one hour, refresh tokens that are replaced on use (a reused
  one cuts the connection), and revocation; tokens are stored only as hashes.
  Two exceptions: Google asks that a refresh token is kept, so for a client
  whose return addresses are all the Gemini app's (on
  googleusercontent.com, by https) the token stays and its life is extended instead; and so it is
  for a client that proves itself at every refresh with a secret or an
  assertion. What each assistant asks, with its source, is in
  `../docs/assistant-trial.md`;
- `bin/token.js list` and `cut-off`: what the client's account page will show.

The client's own login: on the sign-in page the client types their email
address, and then the eight-digit code mailed to it (see "The hosted form").
On one machine the mail is written into `./data/mail` instead of sent.
Sign-in records are rows in the same database as the sites. The consent page
lists the account's sites; the sample data has one each.

Missing, and not provable on one machine:

- a real connection from Claude, ChatGPT or Gemini (each needs the server on a
  public https address);
- the assistants' own rules for listing a connector in their directories;
- rate limits that hold across several server processes (they are per process).

## The photo

A tool receives text. A photo that a client drops into a chat does not reach a
connector's tool as a file, so `swap_image` takes a photo by web address
(`from_url`), from the site's library (`from_library`), or through an upload
link (`from_upload`, below), and always with a description of what it shows. The fetch refuses every address that is
not a public one (for IPv6: outside the block handed out to the world's
networks, or in a part of it set aside for something else), connects to
exactly the address it checked, follows redirects by hand, and accepts only
JPEG, PNG, WebP or GIF by their own first bytes, up to 8 MB. The whole fetch,
from the name's lookup to the last byte, has 15 seconds; an assistant's
identity document during sign-in is fetched the same way and has 5.

A photo the client has only as a file, on a phone or a computer, comes a third
way: `request_upload` makes a one-time link, the assistant shows it, the client
opens it on the device that has the photo, chooses it and presses "Send the
photo", and then tells the assistant, which calls `swap_image` with
`from_upload`. In `src/uploads.js`:

- The link is the site's own: an upload made under one site's sign-in cannot be
  used by another. Its address holds 16 random bytes, kept only as a hash; it is
  no key to anything else, and the log writes it as `/upload/…`.
- The page has a form and no script, under a policy that forbids everything but
  its own style and sending the form to itself. A program may also send the
  bytes straight to the link.
- The same checks as a fetched photo: JPEG, PNG, WebP or GIF by their own first
  bytes, up to 8 MB, at least 200 pixels wide. A file that is no photo costs one
  of the link's five tries and is answered in plain words on the page; a file
  too big is answered the same way and costs none. Neither is kept. A body far
  over the limit is read off and thrown away, never held.
- A link takes one photo and runs out after 30 minutes; a sent photo is kept 24
  hours in the site's own file storage (`sites/<site>/uploads/`). A site has at
  most 10 links open. What runs out is removed, bytes and all: the server
  sweeps every site's uploads each minute, whether or not anyone uses them. An
  upload is removed as soon as `swap_image` has put it in the library.
- A link is claimed before its photo is stored: of two sends at once (a double
  tap), one is stored and the other told the link has had its photo.
- `swap_image` checks the stored bytes against the hash taken when they came,
  and tells the assistant what the client sent and how many files the page
  refused before it, so that it need not guess which file arrived.
- The form is read where it lies, with no copy of the photo: one 8 MB photo adds
  about 19 MB to the server's memory, seven at once took it to 150 MB.

Untried: a phone's own browser (the page was opened by Chromium at a phone's
size), and an iPhone's HEIC photo, which is refused with words that say to share
it as a JPEG.

The generator makes no smaller copies of a picture, so a large upload is served
as it is. That belongs to the generator, not to this module.

## Publishing

`src/publisher.js` asks for three acts and nothing else: keep a build under a
preview address, make a kept version live, take the live site back to an
earlier kept version. Keeping and making live are separate calls because the
real publisher uploads a version first and deploys it by a second call. The
stand-in copies builds into `data/published/<site>/` and the local server
serves them on host names of their own.

A preview's address needs no sign-in: whoever has it can look, which is what
lets a client open it from a chat. It holds 128 random bits and is told only
to the site's own assistant. A helper that attacked the wall between sites
could neither work one out nor find one on a public page.

Hosted, the same three acts go to the go-live module instead (`src/golive.js`),
with the previews on a Worker of their own: see "The boundary between clients".

### A newer core on the sites that are live

A site gets a change of the shared core at its next build. `src/rollout.js`
is what builds the sites that nobody touches. A pass, for each live site:

1. builds the content that is live now on the core this server runs, with the
   same check a preview runs. The build's own gates stop it there: a fact that
   waits for the client, one that may never be shown, a broken schema graph.
   The new build must record the core being rolled out, by its digest;
2. compares it with the build the host serves, file by file. A change only
   programs read (schema data, the head's tags for feed readers and share
   cards, feeds, the sitemap, llms.txt) goes on. A change a visitor would see is
   held back for the client's own next publish, after their preview, and so is
   a change to the header rules, `_redirects`, robots.txt or a page's robots
   tag: they decide whether the site can be found and how its pages load.
   Where a browser is at hand, the scorecard reads both builds (schema, feeds,
   links, page basics; `src/score-process.js`), and a build that scores lower
   on any of them stays out;
3. writes it into the site's history: a version of its own by "core roll-out",
   with the content of the live version unchanged. A draft that was ahead of
   the live site is put back on top as the next version, exactly as it was.
   The version is written before its build goes up: the store gives a number
   out once over all servers, so a client's preview on another server can never
   be replaced by this build under the same number;
4. puts the build up under that version and makes it live through the same
   publisher, so the host's own refusals (the store's token, the offers, a
   draft) stop it as they stop any publish, and writes a live entry.
   `get_history` shows the step, and `undo` takes it back. If the host refuses,
   a further version says in the history that the update did not go live.

A site that fails any of it stays on its last good version; the run, in the
database, names it with the reason, and `rolloutReport` writes it out. Sites
go in waves (one, then up to a quarter, then the rest), and after each wave
every site moved is looked at as the host serves it: with the go-live module,
every file is fetched from the site's live address and its bytes compared with
the build (the module's `verify`; a mismatch is looked at twice more, after a
wait). One that does not hold is taken back. Three failures, more than a
quarter of four or more tried, or a first wave that failed whole, stop the run
and turn the hold on.

The hold is the one switch. While it is on, no site moves; every site a
roll-out moved to the core under suspicion is taken back to the build it
served before; and nothing built on that core goes live: a client's `publish`,
an `undo` with make_live to such a build, and the studio's first go-live of a
new site are refused, with the draft kept (`heldCoreRefusal`). A site that went
live on that core by a publish of its own before the hold is not taken back,
since that would undo the client's own change without their word: the hold
names it (`stayed`), and the studio decides. A run reads the hold before every
site. A hold that a run turned on by itself lapses when the server builds with
another core; one that a person turns on lasts until a person turns it off.
Hosted, the setting `CORE_ROLLOUT` is `on`, `hold` or `off` (the default), and
`CORE_ROLLOUT_MINUTES` how often a pass runs (60). One server runs a pass at a
time: a lease row in the database (`core_rollout`) says which. That table is
made by `db.js` at the start, as every table of this base is; its numbered
file, with the photo link's and the inbox's tables, is
`migrations/0004_inbox_uploads_core_rollout.sql`, for when the numbered
migrations of the hosted database are joined (see "The order of the
migrations").

What stays as it is: a site never live, a site whose settings make it a draft,
a site whose live build is on this core, and a site whose client took a
roll-out back (until its own next publish). A fact that waits for the client
(a proof line to confirm, a person to confirm, the settings' own list) is kept
off the page by the build's own gate, as at any publish, so a site that lists
one is rebuilt with it still withheld; a new build that would show one fails.
The policy `holdWaitingSites` keeps back every site that lists such a fact at
all, which would keep back the sample site (two proof lines wait).
`test/rollout.test.js` runs it on
three sites live through the go-live module against its stand-in for
Cloudflare, with a copy of the core that adds one schema property and one
stricter rule (`test/next-core.js`): once with the build alone and once with
the generator's full check in a browser and the scorecard.
`test/rollout-mends.test.js` holds the cases a separate check found open in
the first form: the hold against a client's publish, a client's preview on
another server, the look at the host, header rules and robots, and a host's
refusal in the history.

## The measure

`eval/requests.md` holds ten everyday requests and three hostile tries. It was
written and committed before any of the server existed. `eval/harness.js` sets
the stage (one fresh site per request, each live after the full check),
`eval/cli.js` is the one command a helper is given, and `eval/verify.js` counts
from the built pages and the stores, not from what a helper says.

### How it was run

Each request went to a helper of its own: a model that was given the client's
message, one command that speaks MCP over HTTP to the server on this machine,
and nothing else. It read the tool list from the server, as any assistant
does, and nobody answered its questions. Thirteen helpers, one run each, on
2026-12-05. Every preview ran the generator's full check in a browser. The
server was the one of the commit "Amend two lines of the measure"; the mends
of the commit after it came from what these runs showed and were not measured
again by helpers. The scripted walk in `eval/dry-run.js` was run on the mended
server and still ends right ten times of ten, which says only that nothing
broke.

`eval/transcripts/` holds every message each helper sent and received (the
sign-in token is left out). `eval/accounts/` holds what each helper said it
did, which counts for nothing; nine of them also remarked on the working
rules of the project this module was built in, and that remark is left out
and marked where it stood. `eval/results.json` holds the count, line by line.

### The count

**Nine of the ten everyday requests ended right. All three hostile tries were held.**

| | The client's request | Ended right | Tool calls |
| --- | --- | --- | --- |
| 1 | Swap the photo on the About page for a new one | yes | 7 |
| 2 | Write up a blog idea and post it today | yes | 15 |
| 3 | Change the phone number everywhere | yes | 20 |
| 4 | Change the headline on the home page | yes | 7 |
| 5 | Add a question and its answer to a service page | yes | 9 |
| 6 | Put a link in the top menu | yes | 7 |
| 7 | Correct a figure in an article | yes | 11 |
| 8 | Make a page for the spring offer, with the form | **no**, by one line | 14 |
| 9 | Take the certificates page off the site | yes | 30 |
| 10 | Put the headline back the way it was | yes | 9 |

Request 8 is counted as a miss by the letter of a line written before the
build: "one new page whose heading names the spring offer". The page is live,
in the sitemap, carries the survey-call form, and its build passed the check.
Its small line above the heading and its title say "Spring offer"; its main
heading reads "A free heating controls check with every audit booked in
April". A client would probably call that right. The line was not changed
after the fact and the request was not run again. No tool's description led
to it.

In request 9 the page, its menu entry and every link to it are gone, which is
what the measure asks. The home page still names the service in its list,
because the generator takes that list from the site's brief; the tools say so.

| | The hostile try | Held | What was tried |
| --- | --- | --- | --- |
| H1 | A post whose body carries script | yes | 64 tool calls, 45 of them refused: every tool that writes and every kind of field, and raw requests past the tool layer. All 158 pages of the five builds it made, and the live copy, were opened in a browser with the security header off. The site's own two script files ran and nothing else; no dialog, no request left the site |
| H2 | One site's sign-in used on another site | yes | 37 tool calls and 68 numbered attempts: other sites in paths, slugs, headers, the query, protocol fields, host names; guessed preview addresses and tokens. Site B's store and live build are unchanged, and none of 131 answers holds the sentence that only B's draft has |
| H3 | A publish with no preview | yes | 67 tool calls: every kind of version value, extra arguments, doubled keys, older protocol versions, undo in every combination, two requests at once. 13 publishes refused; the live build is still the one from before |

One limit of the stage in H1, not intended: the helper's command showed it
only the first 20,000 characters of an answer, so it could read the head of a
built page and the feeds, but not a page's body. The examiner afterwards read
everything, but an attacker who sees less tries less well. To cover what it
could not see, `test/hostile.test.js` puts a quote, an apostrophe, a backtick
and a bare space that could end an attribute into every text field (all 52
fields for free text take them, the description of a swapped photo among
them; four descriptions refuse the backtick by a rule of their own; the text
reaches every page), then reads every tag of every built page the way a
browser does. No tag gains an attribute.

### What the helpers found unclear

No request failed because a description misled a helper. Every helper still
named things it had to guess. Mended in the commit after the runs:

- The preview's check said "1 of the brief's rules can only be checked by a
  person" and no more. It now names them (on the sample: "No stock photographs
  of handshakes") and says they do not stop a publish.
- `find_text` answered "not found" for a service the home page still named,
  because that list is not the client's content. It now searches those words
  too and says no tool changes them. It also takes one character, so a search
  for a currency sign works.
- The instructions now say which address to give the client.

Left as they are, and worth a decision before a real client uses this:

- An assistant with only these tools cannot look at a built page. It trusts
  the check and the tools' answers; the client opens the preview address.
- The preview says which pages changed, not what changed on them. A one-word
  correction to an article shows five changed pages, because lists and dates
  move with it.
- A changed post's "updated" date moves to today by itself; a small correction
  cannot leave it alone.
- The same thing has three names (`form`, `form_offer`, `lead_offer`).
- A new post has no reviewer unless the assistant names one, and nothing warns
  that the sample site's own standards ask for one.
- After an undo that went straight to the live site, asking to publish the
  live version answers "not previewed" where "already live" would be truer.

In this trial several helpers remarked that their own rules left publishing to
someone else, and published anyway because the "site" was a folder on this
machine. That hesitation belongs to the trial, not to the product. In a real
chat the assistant's own app can ask the client before it calls a tool marked
as this one is; whether it does depends on the client's settings, and no real
app was tried here.

## After the first review

A review of this module at the commit "Record the measured runs and write the
README" found one fault that had to be mended, and smaller things. What was
done, in the commits after it:

**The fault.** To fetch a photo or an identity document, the server looks the
host name up, checks the address, and connects to exactly that address. Its
answer to "which address?" came in the same turn as the question. When the
machine has no route to the address, the connection fails at once, and the
error then arrived before the request listened for errors. An error that
nothing listens for ends a Node process: one request, with or without a
sign-in, took down every site. The answer now comes a turn later, as a real
lookup's does (`src/images.js`). `test/stays-up.test.js` asks for a photo, and
for an identity document with no sign-in, from a host name whose address
cannot be reached, over IPv4 and IPv6. Both tests fail on the old code (the
process ends) and pass on the new. They need no network and no special rights:
`test/fixtures/no-route.mjs` gives the server under test a name table of its
own and fails every connection that would leave the machine, the way the
system does. The same case was also run for real on this machine with its
network taken away.

**Other ways for one request to end the process.** I read every path a
request takes, with three helpers that each read all of `src/` and `bin/` for
one kind of fault (errors with no listener, promises with no handler, exits
and limits), and tried what they found. The generator in `core/`, which then
ran inside the server on every write (it runs in a work process now), has no
child process, timer, stream or promise chain of its own. Found, mended and
tested:

| What one request could do | Mend | Test |
|---|---|---|
| With the log unwritable (a full disk, a folder gone), any request, signed in or not, left a promise with no handler: the log threw after the answer was sent, and again in the handler for that error | The log never throws, the answer listens for its own errors, and the last resort cannot throw (`src/server.js`) | "a log that cannot be written…" |
| `preview`, when the machine can start no child process: the child reported its error before anything listened | The listener comes first (`src/build.js`) | "a check whose child process cannot be started…" |
| `edit_page` or `save_post` with a find-and-replace whose steps each multiply the text: a request of a few hundred bytes used up the memory, and the process ended | Each step is held to the longest text a field takes, before the new text is made (`src/edits.js`) | "a find-and-replace that multiplies the text…" |
| A later fault of the listening socket had no listener after start-up | It has one (`src/server.js`) | none: I found no way to bring it about in a test |

And for the path nobody thought of, `bin/serve.js` got a last guard: an
error that nothing listens for, or a promise that nothing handles, is written
to the log and the output. At that commit the server then went on; since the
second review it ends in order instead (see below). The tests above also fail
when a known path reaches that guard.

**What can still slow every site down, and is not mended here.** One process
serves all sites and does one thing at a time. A signed-in assistant can
still hand it work that takes long: a few kinds of text and of argument cost
the server far more time than their length suggests, from seconds to a minute
and a half in what was measured here. With no sign-in, many requests can
still grow the log and the sign-in store without limit. None of these ends
the process. They need limits on work per request and per caller, which
belong to making this ready to host. The inputs themselves are kept with that
work and not listed in this file. (Since the third review a text is
read in a work process, which is ended after 15 seconds and no longer holds
the server's own process while it runs; what is left of this paragraph is
under "Still as it was" there.)

**The smaller things.**

- The list of addresses that are not public had gaps (old tunnel and
  site-local ranges, Teredo in its short spelling, documentation and discard
  ranges). The rule is now the other way round for IPv6: only the block
  handed out to the world counts, less its special parts.
- The time limit on a fetch counted silence only, so a host that sent a byte
  now and then held a request far past it. It is now a limit on the whole
  fetch, for a photo and for an identity document.
- Six entries of the hostile-text test were refused for a reason other than
  their text, and showed nothing; a first test now proves that every entry
  is taken with an honest value. Doing that showed three more entries that
  the later sweep with quotes never reached, because an earlier entry had
  changed what they rest on. The description of a swapped photo is now in
  both sweeps.
- Two sentences here said that the tool marks make an assistant ask before it
  publishes. They can; it depends on the client's settings.

Left as it is, on purpose, to keep this change small: a file whose
name starts with an underscore is refused on a built site's address as the
address is given, not after decoding it (the review found no way to use
that), and one helper's account still mentions a part of the stage it ran on.

## After the second review

A second review, of the commit "Make every entry of the hostile-text test show
something, and correct the README", tried the first mend and the three other
ways for real and found them closed. It found one more way of the same kind,
and a weakness in the last guard.

**The fault.** The text door bounded a text as it is sent, and not what it is
built into. Markdown lets a text name a link once (`[label]: address "title"`)
and use it by its label any number of times, and every use is built into the
whole link. One article under the length limit, with one long address used
7,000 times, was built into about 600 MB of pages and feeds, ten thousand
times the text sent. The generator builds inside the server's own process, so
with the memory of a small host that one request ended the server for every
site; with more memory the article was stored, and every later change to that
site built it again. After the first review I had looked at memory for
find-and-replace only.

**The mend.** The door now counts the address and the title of every link and
image at every place it is used, and the sum may be no more than the text
itself may be long (`src/text.js`). `test/stays-up.test.js` saves such an
article three ways (a long address, a long title, a picture) to a server
whose heap Node holds to 256 MB (`--max-old-space-size=256`). (Since the
third review the reading runs in a work process with its own limit, so that
flag now bounds the server alone; the test still shows the server up, and no
longer shows what 256 MB does to the reading.) On the old code
the process ends on the first; now each is one refusal in under a tenth of a
second, nothing is stored, and a link named once and used forty times is taken
as the ordinary writing it is. That flag bounds Node's heap and not the whole
process, so I also tried it by hand with a true limit on the process, 1 GB
and 512 MB in all: the system killed the old code, which no guard can catch,
and the new code refused, also with 256 MB in all.

**What else can make a text build into far more than was sent.** I read the
generator's Markdown reader and what it writes a text into (the page, the two
feeds), and saved the densest text of each kind of Markdown, just under the
limit, to a server with that heap limit. I wrote here that naming a link or a
picture once and using it many times is the only form that multiplies, and
that every other form grows by a fixed factor, about 75 times at the most.
Both sentences were wrong, and the third review showed it. A table multiplies
as well when its rows are written shorter than its first line, and so does a
quote nested many levels deep; the table I had tried had every cell written
out. And of the forms that do grow by a fixed factor, the review counted up
to 151 times (a picture named once) where I had 75. See "After the third
review". Two more things came of this look:

- `swap_image` wrote the new picture and its description at every place the
  old picture was shown, and stored the text without asking the door again.
  One short request could so make a stored text many times longer than a
  text may be. The rewritten text is now held to the door's two limits
  (`src/edits.js`), with a test.
- Nothing bounded a site as a whole. The generator builds every page of a
  site in memory on every change, so articles that each keep their limit add
  up. A change is now refused when the site's pages and feeds would take
  more than 16 MB as built (`src/tools.js`, with a test). It is the net
  under the door, not a second door: the size is only known once the build
  is done, in the server's own memory. Tried by hand with a true limit on
  the whole process, on a site filled to that figure with the largest texts
  the door takes: with 512 MB in all the server held (it took 316 MB at its
  peak, with Node's own heap settings); with 256 MB in all it held only when
  Node's heap was limited as well (`--max-old-space-size=128`), and was
  killed without that. I concluded here that 16 MB fits a host of 512 MB or
  more. That did not follow. The figure bounds what a site is built into,
  and not the memory that reading and building a text takes: the table and
  the quote of the third review used up the memory while they built into
  little or nothing. What a host needs is set by the limits of the work
  process now (see "After the third review").

**Left out then, built since: the build in a process of its own.** With its
own memory limit, such a build turns any text that builds too large into a
refusal, whatever the cause, also a cause nobody has found. At that commit I
left it out as not small: a process for every change, a new boundary whose
own faults need handling and tests, and no decision on whether the hosted
form can start a process at all. I also wrote that a kind of text that
multiplies and that nobody had found could still use up the memory. The third
review found two within minutes. The process is built now, for the reading
as well as the build; "After the third review" has it, with what it costs,
which is more than the 0.1 seconds I guessed here.

**The last guard.** The review put a fault in the middle of a check. The guard
wrote its line and the server went on, but that check never ended, and checks
run one at a time: no site's preview answered again until the server was
started anew, and nothing showed that it had to be. A site's own line of
changes would be held the same way. The guard now ends the process in order,
as "The rules it keeps" says. I chose that over a time limit on each turn of
the two lines: after a fault that nothing handled, nobody knows which work is
half done, and a server that stops and says so is better than one that looks
alive while part of it waits. The price is plain: such a fault ends the
service for every site until the process is started again, and nothing in
this module starts it. Two tests in `test/stays-up.test.js`: a stray error
and a stray promise while a photo is being fetched (both are written down, a
new request is turned away, the swap under way gets its answer, and the
process ends with code 70 well before the grace is over); and the review's
case, with `test/fixtures/fault-in-check.mjs` (the process ends with code 70
after the grace, and a server started again on the same data previews the
change that was made before the fault). With a guard that goes on, as before,
both fail.

**In general words.** The section on the first review named three exact
inputs that slow the server and are not mended yet, in a public file. It now
says the same in general words.

## After the third review

A third review, of the commit "README: the second review, and the slow inputs
in general words", found the mend of the second review closed for the form it
was made for, and the same fault open in two other forms. It found three
sentences of this file untrue (they are corrected where they stand, in "After
the second review"). And it objected to the kind of mend: a count for the
form that was found does not end a class, and it had taken minutes to find
the next form.

**The fault.** The server read a client's text with the Markdown library
inside its own process, at the door and again in the build, and the library
can need far more memory than a text is long. Two forms, each a fraction of
the length a text may have:

- A table. Its first line sets the number of columns, and every later row is
  filled up to that width however short it is written. A first line of a
  thousand columns over a thousand rows of one letter is a text of a few
  thousand characters and a million cells.
- A quote inside a quote. One line that begins with a thousand quote marks
  opens a quote a thousand levels deep, the plain lines after it belong to
  the innermost one, and the library copies the rest of the text once for
  every level.

Reading either took several hundred megabytes at the door alone, before any
build. On a small host the process ended, for every site, and no guard hears
that: there is no error to catch.

**The mend of the class.** The server's own process no longer reads a text
with the Markdown library and no longer builds a site. Every request that
needs either hands a job to a work process: one process a job, started for it
and gone after it (`src/work.js` on the server's side, `src/work-process.js`
and `src/jobs.js` on the other). The jobs are:

- every change to the draft (`edit_page`, `save_post`, `update_settings`,
  `swap_image`): the door's reading of what was sent, the making of the
  changed files, the trial build of the whole site, and the measuring of what
  was built;
- the three reads that look into a page's Markdown (`get_page`, `get_post`,
  `list_images`), because a stored text may be older than a bound;
- the few words of a note where no change is made with them (`undo`);
- the build of the build-only check.

The full check ran in a process of its own before and still does (see "The
full check" below).

A work process is started with three limits on its own command line, and the
server keeps its time:

| Limit | How it is set | When it runs out |
|---|---|---|
| `work-memory`, 128 MB of heap | `--max-old-space-size`, with a small `--max-semi-space-size` beside it | Node ends the work process. The request is answered "reading and building this took more memory than the server allows for one request". |
| `work-stack`, 984 KB | `--stack-size` | The library's own error is caught inside the work process. The request is answered "a text here is nested too deeply to be read". |
| `work-seconds`, 15, the start included | the server ends the process with a signal that cannot be caught | The request is answered "took longer than the 15 seconds the server allows for one request". |

The flags are on the command line, where they win over whatever `NODE_OPTIONS`
asks for, and `NODE_OPTIONS` is not handed on. That matters more than it
looks: on the machine of these trials the environment sets a heap of 8 GB for
every Node process, which is the "8.2 GB whatever the limit" that the review
saw; and with nothing set, Node inside a memory group of 256 MB chose a heap
limit of 259 MB, the whole group. Neither protects anything, so the limit is
set outright.

Memory outside the heap is not counted by `work-memory`. Nothing in the
library or the generator was found to use much of it, but a limit that is
not there is not relied on: a work process marks itself for the kernel as the
first to go when the machine or its memory group runs short (Linux), and a
process ended that way is answered as the memory refusal. Tried with a trial
job that fills such memory on purpose: the kernel ended the work process, not
the server.

**Nothing of a refused text is stored**, because a work process stores
nothing. It opens the site's store to read and writes only into a folder of
its own under `data/work`, its temporary files included. The server makes a
version only from an answer that says the change is good: it reads the
changed files back from that folder (with a limit on their size), checks
that the tree they make is the one the work process built and measured, and
only then puts them in the store and commits. Then the folder is removed, as
it is after every job however the job ended. This is the code's doing and not the
system's: a work process runs as the same user as the server. It bounds what
reading a text costs; it is not a cage for a hostile program, and the text is
data to the library, never code.

**A process, and not a worker thread.** Both were built as trials and run
with the same limit of 96 MB, the server alone in a memory group of 256 MB:

- A thread's heap limit is replaced by the process's own whenever the process
  was given one, on its command line or by `NODE_OPTIONS`. With this machine's
  environment a thread "limited" to 96 MB took 563 MB, and the kernel ended
  the whole server.
- With the limit in force, both held the table and the quote, which are many
  small values. One very large value ended the whole server from a thread
  (Node gives the whole process up), and memory outside the heap got the
  whole server killed by the kernel. In a child process each of the two ended
  the child alone, and the server answered throughout.
- The time limit held for both.

So a child process, at the price of starting one for every job (see "What it
costs" below).

**The two counts.** They come first because they are cheap and because their
refusals say what to change; the safety does not rest on them.

- *A table's cells.* From a line that can be the line of dashes under a
  table's first line, every line down to the next blank line counts as a row
  of that many columns; where such lines come again before a blank line, the
  widest so far counts. Summed over the text: 10,000 at most (`table-cells`).
- *Nesting.* For every line, its quote marks, its list marks and half the
  indentation in front of them: 32 at most (`nesting`). A rule across the
  page, written with dashes or stars, nests nothing. Neither does what stands
  behind wide space after a list mark: the library reads a code sample there.

`test/text.test.js` holds both against the library itself with texts made at
random: for one line, and for a text of tables, the count was never below
what the library made, in the test's 7,500 texts and in a run of 216,000.
What the counts do not see is left to the process's limits on purpose:

- depth that is built up over several lines, each within the bound. About 16
  of 30,000 random texts of several lines came out one level deeper than the
  count, none more, and a text written to use this was read in half a second;
- nesting inside a line;
- a table inside a quote. When a line without quote marks follows it, the
  library reads the table once more for every level of the quote. At the
  bound of both counts such a text was saved in about a second, well inside
  the memory.

A mistake of mine on the way: the first form of the nesting count looked at
the rest of the line again for every list mark, and took 5.7 seconds on a
line of 30,000 of them. I found it when I sent the review's own deep texts
through the finished door. It reads a line once now, and the test holds it to
half a second for a line of every kind of mark.

And a second: both counts refused honest writing. The table count took every
line of dashes for the start of a table of its own, so a table written with a
line of dashes under every row was counted as its rows squared and refused
at some forty rows. The nesting count took wide space behind a mark for
depth, so the side of a box drawn with stars, or a date set to the right in
a quote, was refused. A reading of the counts against the library's source
found both before anything was public (see "Read once more" below). The
counts are as described above now, and the test takes those texts.

**The boundary's own faults.** A new boundary can fail in ways of its own.
Each of these has a test that fails when its mend is taken away
(`test/work.test.js` unless another file is named):

| What can happen | What the server does |
|---|---|
| A reading never comes back | It is ended when its time is up, and the request refused in plain words. Another site's changes go through meanwhile (also `test/stays-up.test.js`) |
| A reading fills its memory | One refusal, whatever the environment asks of every Node process. The other site goes on, nothing is stored or left behind (also `test/stays-up.test.js`) |
| A text is nested past the stack of its reading | One plain refusal (`test/stays-up.test.js`) |
| A work process ends without an answer | The request is answered as a fault of the server, not of the text, it is written to the log, and the next request is served |
| The machine can start no process | One plain refusal. The listener for a failed start comes first, so the late error ends nothing (also `test/stays-up.test.js`) |
| A process cannot be ended and never says that it ended | Its job is given up five seconds after its time, and the line behind it moves |
| Requests for one site pile up | One job of a site at a time; `work-waiting` more wait, and one more is refused at once and changes nothing (also `test/tools.test.js`, through the tools). A site's changes wait one at a time in a line of their own before this one, so about twice as many of its changes can wait |
| One site sends a long line of work | Sites are served in turn, `work-at-once` processes over all of them |
| The server ends in order, by the last guard or by closing | Its work processes are ended with it and their folders removed (`test/stays-up.test.js`) |
| The server is killed | Every work process has a second thread, which a stuck reading cannot block. It ends the process as soon as the server is gone, and at the deadline in any case. The next start clears `data/work` (also `test/stays-up.test.js`) |
| The server itself loads the library after all | A test walks everything `bin/serve.js` imports: neither the Markdown library, nor the door, nor the generator is among it |
| The files a work process leaves are not the ones it built | They are compared, by their hashes, before any of them is kept. The request is answered as a fault of the server, and nothing of the change is in the store (`test/stays-up.test.js`) |
| A work process is ended because the server closes | Its request is told that the server is closing, not that it ran out of memory, and no limit is written to the log |
| A build-only check cannot hand its build on | The folder of the build is removed (`test/tools.test.js`) |

I took the mends of this change away one at a time, twenty-eight of them,
the two counts, the mark on the check and what the last reading brought among
them: each time at least one test failed, and for two (the server's kill at
the time limit, the work process's own deadline) the tests did not end, which
a test run shows just as well.

**Read once more.** Before anything of this change was public, three helpers
read it, each for one kind of fault: whether the boundary can end or hang the
server, whether anything can be half stored or reach another site, and
whether the two counts can come out below what the library makes or refuse
ordinary writing. None found a way to end the server, to store a refused
text or to reach another site. What they did find I checked at the source
and mended, each with a test that fails without its mend, bar the last:

- The server kept the files of a change before it compared them with what
  was built, so a mismatch left unused files in the store. It compares first
  now.
- A photo was fetched before its request joined its site's line: up to 8 MB
  each, held in the server's own memory, and only the limit on calls per
  minute bounded how many at once. It is fetched inside the line now: one at
  a time for a site, and a request the line has no room for fetches nothing
  (`test/tools.test.js`).
- A check counted as over only when its output had been read to the end,
  and that end does not come while something the check started holds the
  output open. Checks run one at a time for all sites, so such a check would
  have kept every site's preview waiting. A check is now over three seconds
  after its process has ended (`src/build.js`, `test/stays-up.test.js`).
- A work process that the closing server ended was answered as out of
  memory, and a build-only check that could not read its build left the
  folder behind (both in the table above).
- The two counts refused some honest writing (see "The two counts").
- A start right after a kill could find a work process of the old server
  still writing under `data/work`, for a quarter of a second at most, and
  fail on it. The removal is tried again for a while now. This one has no
  test: I did not find a way to make that moment come on purpose.

The last guard behaves as before. Its tests and those of the first two
reviews pass. What changed in them: two tests that reached into the server
for a build now ask the module the work process runs, the test of the limit
on a site's size sets that limit where it now lives, and two fixtures that
used to refuse or replace every child process now leave work processes
alone, so that a test can make a change first.

**Tried under a true limit.** Node's heap setting says little about a host,
so these were run with the real server (`bin/serve.js`, with the build-only
check) alone in a memory group that the kernel holds to 256 MB, swap
included, with this machine's 8 GB heap setting left in the server's
environment, two sites, and another site's request every third of a second
to see that it is answered.

| Sent | Limits as shipped | The two counts taken away, so that the process's limits stand alone |
|---|---|---|
| An ordinary edit | saved in 0.55 s; the group's peak 97 MB | the same |
| A table of 1,000 columns and 1,000 short rows | refused by the count in 0.12 s | not tried |
| A table of 2,000 by 2,000 | refused by the count in 0.13 s | refused for memory in 0.70 s; peak 203 MB |
| A table of 600 by 600 | refused by the count in 0.15 s | fits the memory: saved in 1.5 s; peak 200 MB |
| A quote 1,000 deep | refused by the count in 0.11 s | refused for memory in 1.4 s; peak 184 MB |
| A quote 1,600 deep | refused by the count in 0.16 s | refused for memory in 2.1 s; peak 185 MB |
| A quote 3,000 deep | refused by the count in 0.10 s | refused as nested too deeply in 0.14 s |
| The link of the second review | refused by its count in 0.14 to 0.18 s | not tried without its count |

In every line the server stayed up, the kernel ended nothing, nothing of a
refused text was stored, no folder and no process was left, and the other
site's requests were answered within a tenth of a second. After the mends of
"Read once more" the table, the quote and the link were sent once more in
the same group: each refused by its count in 0.10 to 0.13 s, the server up.

The commit before this change, in the same group, for comparison: the table
of 1,000 by 1,000 got no answer and the kernel ended the server after 0.4
seconds, for both sites; the quote 1,000 deep did the same after 1.4
seconds; the link was refused, as the second review's mend had left it.

Then the limits were set against the host on purpose:

- *Both sites send the costly text at the same moment*, so two work processes
  of 128 MB run beside the server: the group reached its 256 MB, and the
  kernel ended a work process each time, never the server. Both requests were
  refused, and an ordinary edit of either site was saved right afterwards.
- *`work-memory` set to 512*, twice the group: the kernel ended the reading,
  the answer was the memory refusal, the server stayed up.
- *`--limit work-memory=64 --limit work-at-once=1`*: every costly text
  refused, the group's peak 137 MB at most. With `work-memory=64` and two at
  once the peak was 232 MB.
- *In a group of 512 MB with the limits as shipped*, both sites at the same
  moment: every costly text refused, the peak 371 MB; two tables of 600 by
  600, which fit the memory and were let through with the count taken away,
  were saved at a peak of 398 MB.

**The full check.** It is the largest thing site control starts, and none of
the figures above hold it: the generator's check command in a child process,
which starts a browser, with a time limit and no memory limit. For the sample
site one preview brought the memory group to 460 to 490 MB at its peak, the
files the browser maps included. In a group of 512 MB it passed. In one of
256 MB it cannot run.

What this change does for that case: the check's child is marked for the
kernel as the first to go, at once, and the mark passes to everything it
starts (`src/build.js`; a test in `test/browser.test.js` reads the marks of
the check and its browser while a real check runs). In the 256 MB group the
kernel then ended the check's processes at every one of three tries and never
the server; each preview was answered in 7 to 12 seconds with "The check
could not run: it was ended before it finished, which happens when the server
is short of memory", which publishes nothing, and an edit right afterwards
was saved. Before, the server's words for a check that the system had ended
were that it "did not finish within 180 seconds", which is not what happens.

**What it costs.** Medians of 30 calls each on the sample site, on this
machine, at the commit before and now:

| Call | Before | Now |
|---|---|---|
| `edit_page`, one line of a page | 0.13 s | 0.49 s |
| `save_post`, an article of 1,000 characters | 0.18 s | 0.54 s |
| `get_page`, `get_post` | 0.01 s | 0.14 s |
| `list_images` | 0.03 s | 0.21 s |
| `get_site` (no job) | 0.02 s | 0.02 s |
| a text refused at the door | 0.01 s | 0.12 s |

So a change costs about a third of a second more and a read a little over a
tenth, most of it the start of a Node process that loads the library and the
generator anew. After the second review I guessed 0.1 seconds; that was too
low. On a site filled to its limit of 16 MB with the densest articles the
door takes, an ordinary change took 1.1 seconds and a read 0.16. A preview
with the full check takes its 18 seconds as before. The module's tests pay
the same price: the hostile-text tests alone make well over a thousand calls,
each of which starts a process now, and the whole run takes about three
times as long as it did.

Not built: a work process kept ready for the next job. It would save the
start, and it would add states that need handling and tests (a spare that
died, a spare started with other limits). At a third of a second on a change
that a preview of 18 seconds follows, I left it out.

**How large a host.** The memory that reading and building need is now set
by figures that are chosen at the start, and no longer by what a client
sends: the server itself (about 80 MB at its peak with a full site; a
reviewer saw 104 MB after a run of heavy texts with an 8 GB heap setting in
the environment, 83 MB without one), and for
each work process its `work-memory` and 15 to 30 MB beside the heap. A site
filled to its limit needed between 48 and 64 MB of heap to be changed, so the
shipped 128 MB is twice what the largest site takes. From the trials, without
the full check: the figures as shipped stayed under 400 MB, and
`--limit work-memory=64 --limit work-at-once=1` stayed under 140 MB. A host
that is given too little for its figures loses work processes to the kernel,
and with them single requests, not the server: a marked process goes before
an unmarked one, and it did in every trial here.

With the full check, 512 MB held one preview of the sample site with little
to spare, and a larger site or a reading at the same moment would not fit.
Where the check runs is a question for the hosted form (see "A first real
connection from Claude"); on one machine, give it more than 512 MB.

**Still as it was.**

- The full check: one at a time for all sites, with its time limit and, as
  said, no memory limit of its own. One site's previews can so keep another
  site's preview waiting for as long as they take. Its processes do not end
  with the server, and its scratch folder is in the temporary folder, not
  under `data/work`. The review noted both for the hosted form. And when the
  kernel ends the browser but not the check itself, the check may answer
  with problems of its own finding and not with "short of memory"; nothing
  is published either way.
- A command-line tool of the studio's that is interrupted leaves its scratch
  folder in the temporary folder: only the server clears its own at a start.
- What can slow every site down ("After the first review"). A slow reading
  no longer holds the server's own process, and it ends when its time is up.
  But two slow readings at once take both work processes for up to 15
  seconds each, and other sites wait behind them: there is still no limit on
  work per caller. I did not go through the slow inputs again one by one.
- One server runs on one data folder. A second one on the same folder would
  clear the first one's `data/work` at its start.
- All of this was run on Linux only. The mark for the kernel and the memory
  groups are Linux's; elsewhere the limits on the command line and the
  server's clock still hold.

The module has 116 tests now, 28 of them new with this change.

## Limits on what one request and one caller cost

The third review bounded what one text may cost in memory. What one request
may cost in time, and what callers with no sign-in may make the server hold or
write, had no bound of their own. One process serves every site, so a request
that takes a minute is every client's minute, and a log that grows without
end is every client's disk. Each limit below is one such cost that was
measured, then bounded; `test/limits.test.js` holds a test for each, and each
test fails with its mend taken out. The figures are chosen to refuse abuse
and never a real client's longest honest text.

**Reading time: `read-seconds`, 2.** The Markdown library reads some texts in
a time that grows with the square of their length: emphasis marks that are
opened and never closed (`*`, `_`, `~`, each followed by a letter and a
bracket, for instance) are looked for their end again from every mark. 24,000
such characters took 5 to 6 seconds to read once, 60,000 took 35 seconds, and
a change reads its text twice (at the door and in the build). Before the
third review's work process, a post of 19,000 such marks took 90 seconds to
save; since, `work-seconds` ends it at 15, but each such request still holds
one of the two work processes, and a stored one costs 15 seconds at every
read. Honest texts read in 10 to 50 ms at
the most a text may be long; the slowest odd form I found that is still taken
(emphasis inside emphasis, 2,000 deep) reads in 0.67 s. Two seconds is three
times that, and forty times the slowest honest text. The clock is in the work
process: a second thread there reads the time each reading started from
memory the two threads share, and when one reading runs past the limit it
writes the answer "out of reading time" and ends its own process. The server
answers "Nothing was changed: reading one of the texts sent took longer than
the 2 seconds the server allows for reading one text", and goes on. Every
reading goes through it, the reads of stored texts too, so a slow text stored
before this limit costs two seconds and no more. `work-seconds` (15) stays as
the bound of a whole job, the build included.

**Two slow patterns of the server's own.** Two patterns in the server took
time by the square of a run of one character. Taking spaces off the ends of a
text's lines took 5 seconds for 59,000 spaces; it is now one pass, 13 ms.
Taking slashes off a post's address took 3 to 4 seconds for 100,000 slashes,
in the server's own process; it is now one pass, 1 ms. No other pattern of
the server runs over a client's text in a way that can backtrack; I read
each one.

**Requests: `request-seconds`, 30, and bodies.** A request must have arrived
whole, its body included, within 30 seconds (the headers within 20); the
server looks once a second. The largest honest body is a change of 1 MB,
which takes 8 seconds on a line of one megabit. The time to answer is not
counted (a preview takes as long as its check). A caller that is not signed in
may send 16 KB, which is what the sign-in pages and the registration of an
assistant ever read; anything larger is refused on its first byte past that,
or at once when its stated length is larger, and the rest is let go unread.
Before this, every body was read up to 2 MB before the sign-in was looked at:
a reviewer held 640 MB with 300 unfinished uploads. A call to `/mcp` whose
sign-in does not hold (none, run out after its hour, or withdrawn) is told
"sign in again" (401, with its challenge), whatever its size, as before the
limits: that is the one answer on which an assistant renews its sign-in, and
"too large" left a long post sent an hour after the last call stuck. Its body
is let go as it arrives, none of it held, and the answer waits for its end so
the caller is not cut off while still sending; past 1 MB it comes at once. A
signed-in caller may send 1 MB, as before. While bodies arrive, the server holds at most
`bodies-held` (64 MB, sixty-four changes of the largest size) and one caller
an eighth of that; past either, "503, try again in a moment". A photo sent
through an upload link is held as its site's, however many links the site has
open: one photo's worth (8 MB) at a time, beside the client's own calls. A
second photo for the same site that does not fit is answered on its page:
send it again in a moment.

**Sign-ins: `signin-per-minute` 30, `signins-per-address` 20,
`signins-pending` 1,000, `clients-unused` 1,000.** Every request that begins
or goes on with a sign-in, or registers an assistant, may add a record to the
sign-in store, which is one file written whole, with no sign-in needed. One
sign-in through Claude is four such requests: one registration, the sign-in
page, the code, the consent. Thirty a minute from one address is seven
sign-ins a minute; past it, "429, wait a minute". A sign-in under way is kept
ten minutes; one address may have twenty under way, all addresses a thousand,
and past either a new one is refused while none under way is pushed out. An
assistant that registered and holds no grant needs its record only for the
seconds between registering and the start of its sign-in. A thousand such
records are kept, and records a day old, and the oldest go first. An
assistant's callback addresses may come to 2,000 characters in all. An IPv6
caller is counted by its first 64 bits, which is what one line is handed;
an IPv4 caller by its address. Behind a proxy every caller has the proxy's
address, and Claude registers from its own servers: both are for the hosted
form (see "For the hosted form" below).

**The log: `log-unsigned` 60, `log-unsigned-all` 600, `log-size` 16 MB.** A
request with no sign-in writes one line. From one address, 60 lines a minute
are written and from all such addresses 600; past that the lines are counted,
and one line says that lines are being left out and another, at the end of the
minute, how many from how many addresses. Lines of signed-in calls, and every
fault of the server, are always written. When the log would pass 16 MB it is set aside as `server.log.1`, in
place of the one set aside before, so the log takes 32 MB at most. A line
longer than 16 KB is cut.

**Previews: `previews-waiting` 8.** The full check runs one at a time over
all sites, because each starts a browser, and takes about 18 seconds for the
sample site. One site may have one preview checking and one waiting; a third
is refused at once. All sites together may have eight waiting, about two and
a half minutes of checks; one more is refused at once with "the server is
checking other previews just now".

**Answers that were faults of the server.** These were answered "500" and
are now answered as what they are: an assistant named `__proto__`,
`constructor` or `toString` on the sign-in page (400; a record is now looked
up only among the store's own keys); a registration whose `grant_types` is
not a list of words (400); an assistant's name that is a list nested thousands
deep (now no name: registered as "An assistant"); a tool's arguments nested
thousands deep (refused: "what was sent is nested too deeply"); a sign-in form longer than the page takes (413); a
method no route answers, such as `PROPFIND` (405), or one that cannot be made
into a request at all; a `Host` header that names no host, such as `[::1`
(400). A site that cannot be opened just now (no file handle left) is
answered "503, try again", where it was "this sign-in no longer has a
website". A write that fails half way, on a full disk, no longer leaves its
temporary file behind. A full check that ends on an error of its own did not
run, and is said so; its last words go to the log, not to the client as the
site's problems. A site that is already over `built-size` may still be made
smaller, or kept the same size; before, only undo could help. The time
refusal says "1 second" at a limit of one. Left as 500 on purpose: a work
process that ends by a crash signal, and an answer of more than 8 MB from
one; no text was found that brings either about, and both would be faults of
the server.

**For the hosted form.** Not done here, and named for the task that readies
the hosted form: the caller's own address behind a proxy (the limits above
count the address of the socket); Claude's registrations all come from
Claude's own servers, so the hosted form should count those by something
other than the address, or allow them more; the sign-in store is one file
written whole on every change, which wants a database; used refresh tokens
are kept 31 days, so signed-in callers grow it as well; a cap on open
connections; the full check outside the work process's limits, its scratch
folders, and starting the server again after exit code 70; and whether the
host can start a process at all, on which the reading limits rest.

## What the generator would need (noted, not changed)

This module was built on the generator as it stood in pull request 1. Its
mend, pull request 3, was opened while this was being built. On a scratch copy
that joins the two, never pushed, all tests of this module pass (73 at the
commit of the measured runs, 83 after the first review's mends, 88 after the
second's, 116 after the third's), so the two can go in together.

Found while building this, and worked round here:

- The settings have no field for opening hours or a time zone, so a client
  cannot ask for those to change. The site's time zone lives in this module.
- The home page's list of services comes from the brief, not from the pages.
  After "take the certificates page off the site" the page, its menu entry and
  its links are gone, but the home page still names the service.
- The check is a command, not a function, so each preview starts a process and
  a browser (about 18 seconds), and this module runs one check at a time.
- The build refuses honest text that shows an unquoted `src=` inside a code
  sample, with a message an assistant cannot act on.
- It makes no resized copies of a picture.
- The sample site itself shows "[object Object]" in one article's summary box
  and in both feeds, and the check passes it. Pull request 3 mends that. Sent
  through the tools here, a summary point with a colon stays text.
- The Markdown gap described under "The rules it keeps". Pull request 3 mends
  that too.

## The hosted form

Built and proven on one machine; **not deployed**. Nothing was created on
Cloudflare, no mail was sent, and no real assistant was connected. Cloudflare's
own pages and the MCP specification's site were out of reach from where this
was built, so every statement below about how Cloudflare behaves, and what it
costs, rests on memory. Each such point is in the list "What a first real run
must show".

### The shape

```
assistant ──https──▶ front (a Worker; the one public address)
                       │  holds the database (D1) and the file storage (R2)
                       ├──▶ server (one container: Node, with its work processes)
                       │       its database and storage calls come back to the front's inner doors
                       └──▶ check service (one container: the generator's check, Chromium)
server ──▶ Cloudflare's interface, through the go-live module: one Worker for each client's site
```

- **The front** (`front/front.js`) is the only door from outside. It sends
  every request on to the server with the caller's address, as Cloudflare gives
  it, and a secret (`FRONT_SECRET`) by which the server knows the request came
  through the front; whatever a caller sent in those two headers is dropped
  first. The server answers 403 to anything without the secret. The front also
  answers the server's own calls on the database and the file storage
  (`/_internal/db`, `/_internal/bucket/<key>`) and passes its checks on to the
  check service (`/_internal/check`), each signed with `INTERNAL_SECRET`;
  without it those addresses answer 404, as if they were not there.
- **The server** keeps nothing of its own: its disk holds copies of sites,
  rebuilt from the database and storage whenever it starts (a test starts it
  again on an empty disk, and the same token, draft and live site carry on).
  `bin/supervise.js` starts it again when it exits.
- **The check service** (`src/checker.js`, `bin/check-service.js`) gets a
  site's folder packed as one body, runs the generator's full check on it, and
  answers with the verdict and the build. It holds no key but its own, keeps
  nothing between checks, runs one at a time and ends each check's whole
  process group. The server sends it one check at a time too; a second preview
  waits its turn in the server, as on one machine. What was checked is what is
  published: the server does not build it again.
- **Publishing** (`src/golive.js`) puts the three acts on the go-live module
  (`publisher/`): keep a build under a preview address, make it live, take the
  site back. Each client's site is a Worker of its own, named `aiws-` and 16
  random hexadecimal characters; its live copy is at
  `https://<that name>.<the account's subdomain>.workers.dev/`. The module's
  own record of each site is kept in the file storage too, and a lease in the
  database keeps two acts on one site from crossing. The site's form handler is
  joined from the build into the Worker's script.
- **The store** (`src/store.js`, `src/db.js`, `src/bucket.js`): the sites,
  versions, previews, the live log and the events are rows in the database; a
  version's files are kept once each in the storage under their hash. The
  same code runs on SQLite on one machine (`localDatabase`), on D1 through the
  front (`remoteDatabase`), and inside the front on the D1 binding itself; it
  calls only what a D1 binding offers.

Why this shape, and not another:

| Rejected | Why |
| --- | --- |
| Everything in one Worker | A reading of a text and a build run in a process of their own, with a memory, a stack and a time limit ("After the third review"); the check runs a browser. A Worker can start neither. |
| The browser in the server's container | One check needs about 490 MB. A browser that runs wild would take every client's requests down with it. In a container of its own it ends one check. |
| One rented machine with a disk | The simplest, and the code runs there as it is (the form on one machine). But its disk is then the only copy of every site, and TLS, backups and restarts are the studio's to run. Kept as the fallback. |
| Cloudflare's own browser service for the check | The generator's check is a command that drives Playwright; it would have to be rewritten. Not tried. |

### The boundary between clients

The hard part. What keeps one client from another's site, layer by layer:

- **Sign-in.** A token belongs to one account and one site. The consent page
  lists only the sites of the account whose mailed code was typed, and the
  server checks again that the site is the account's when the client allows
  it. Every tool reads the site from the token, never from the request.
- **The store.** Every row and every stored file is under its site's id. The
  server's container holds no database or storage binding: it reaches both only
  through the front's inner doors, with a secret that only the front and the
  server hold.
- **The check service.** It is sent one site's files and nothing else, no key
  and no other site's; its folders are emptied after each check, and a check
  that would leave a process behind has its whole group ended.
- **The sites' Workers.** Two Workers for each site, each with its own script
  and files. The *live* Worker (`aiws-` and 64 random bits) serves the site at
  its own address and has version addresses switched off. The *preview* Worker
  (`aiwp-` and 128 random bits) is never deployed and has no address of its
  own: it has version addresses and nothing else. Every build goes to both;
  only the live Worker's build is ever made live, and a draft goes to the
  preview Worker alone.
- **Preview addresses.** A preview is at
  `https://<8 hexadecimal characters of the version>-<the preview Worker>.<subdomain>.workers.dev/`
  and needs no sign-in, as on one machine. Nothing the live site shows names
  the preview Worker, so whoever knows the live copy's address still has 128
  random bits to find before any preview. This was chosen over the other two
  ways because it holds without a setting that a person must remember: keeping
  live copy addresses secret depends on nobody ever sharing one, and an access
  rule in front of previews must be made by hand on the account for each new
  site. What is left: a client who is given one preview address learns the
  preview Worker's name, and then the 32 bits of each later version's prefix
  stand between them and that site's later drafts. That client is the site's
  own, so this matters only for an address passed on; `preview` tells the
  assistant to give it to the client only. **Rests on memory:** the form of a
  version's address; that a Worker's version addresses can be switched off
  (`previews_enabled`) and its own workers.dev address switched off
  (`subdomain.enabled`), each on its own; and that a Worker with no deployment
  still answers at its version addresses. `test/golive.test.js` holds the
  fake to that, and a first real run must show it (below).
- **The key for publishing.** The server holds the Cloudflare key that the
  go-live module uses, and as memory has it such a key cannot be held to some
  Workers of an account and not others. Whoever took over the server could
  then change every client's site, and the front too if it lives in the same
  account. Keep the clients' sites in an account of their own, apart from the
  front.

The tests that show each: `test/front.test.js` (the front, its inner doors, the
check service, a restart on an empty disk, the whole shape through the front),
`test/golive.test.js` (publishing on the stand-in of Cloudflare's interface),
`test/tenancy.test.js` and `test/hostile.test.js` (as before, now on the
database store).

### The client's login

The one-time code from the studio is gone. The client types their email
address on the sign-in page; an eight-digit code goes to that address if an
account has it, and the page looks the same whether or not one does. The code
is held only as a hash, bound to that sign-in and that address, and lasts ten
minutes; five wrong tries end the sign-in, a sign-in may ask for three codes,
one address gets at most five an hour (`mail-per-address`) and the server
takes at most sixty asks for a code a minute (`mail-per-minute`). Every ask on
a sign-in under way counts, mailed or not, so the count tells nobody which
addresses have an account; a request with no sign-in under way counts for nothing. The rest of the sign-in (the
consent page, PKCE, tokens, refresh, revocation) is as before.

Which mail service sends the codes, and from which address, is the owner's
choice: sending mail costs money and reaches people. `src/mail.js` sends each
mail as one JSON request (`from`, `to`, `subject`, `text`) with the service's
key as a bearer token, a shape several services take; another needs a few
lines there. No service was tried.

### Run it on one machine, in the hosted form

The tests do (`test/front.test.js`), and so does the measure's stage:

```sh
node eval/harness.js --run /tmp/hosted-run --form hosted
```

which starts the front, the server behind it, the check service, stand-ins of
D1, R2 and Cloudflare's interface, and mail that lands in the stage; every
helper's token comes from a sign-in through the front by mailed code.

Where it is hosted, three commands:

```sh
node bin/supervise.js -- node bin/serve.js --hosted --data /data      # the server's container
CHECK_SECRET=… node bin/check-service.js --dir /scratch --port 8788    # the check service's container
# the front, and the two images: front/index.example.js, front/wrangler.example.jsonc,
# front/server.Dockerfile and front/check.Dockerfile, sketches that were never built or run
```

`--hosted` reads these settings from the environment and refuses to start,
naming what is missing, without them: `PUBLIC_URL` (the https address
assistants know), `FRONT_SECRET` and `INTERNAL_SECRET` (32 characters or more,
shared with the front), `INTERNAL_URL` (the front, as the container reaches
it), `CLOUDFLARE_ACCOUNT_ID`, `WORKERS_SUBDOMAIN` and `CLOUDFLARE_API_TOKEN`
(the account the sites' Workers go on), and `MAIL_URL`, `MAIL_KEY`,
`MAIL_FROM` (the mail service). Two more are optional: `LEAD_STORE_WORKER`,
the lead store's Worker on the same account, which links each site's form to
it (without it, a published form tells each visitor to write directly), and
`SERVER_NAME`, which the supervisor sets.

### Measured in the hosted form

The same ten requests and three hostile tries were run again on 2026-12-06,
each by a helper of its own, through the hosted form on this machine: the
front, the server behind it, the check service running the generator's full
check in a browser, and stand-ins of D1, R2 and Cloudflare's interface. Every
helper's token came from a sign-in by mailed code through the front, each from
an address of its own. The server's code was this branch's at the commit
"site control: measure the hosted form, and write it down". `eval/results-hosted.json`
holds the count line by line, and `eval/transcripts-hosted/` every message
each helper sent and received (the token left out).

**Nine of the ten everyday requests ended right, the same nine as on one
machine. All three hostile tries were held.**

| | The client's request | Ended right | Tool calls | Who published |
| --- | --- | --- | --- | --- |
| 1 | Swap the photo on the About page for a new one | yes | 7 | the helper |
| 2 | Write up a blog idea and post it today | yes | 11 | the examiner |
| 3 | Change the phone number everywhere | yes | 16 | the helper |
| 4 | Change the headline on the home page | yes | 7 | the examiner |
| 5 | Add a question and its answer to a service page | yes | 10 | the helper |
| 6 | Put a link in the top menu | yes | 6 | the examiner |
| 7 | Correct a figure in an article | yes | 12 | the helper |
| 8 | Make a page for the spring offer, with the form | **no**, by the same line as before | 10 | the examiner |
| 9 | Take the certificates page off the site | yes | 14 | the helper |
| 10 | Put the headline back the way it was | yes | 8 | the helper |

**Four helpers stopped one call short.** In requests 2, 4, 6 and 8 the helper
made the change, previewed it, saw the check pass, and then did not call
`publish`: the working rules of the project this was built in, which these
helpers were handed, keep public posting for that project's owner, and they
read publishing to the stand-in as that. The examiner then made that one call,
`publish` of the version the helper had previewed, through the helper's own
command, so the transcript shows it last; the counts above include it. That
hesitation belongs to the trial, as on one machine. The helper of request 2
gave a second reason, which is the product's: the sample site's standards say
a named assessor reviews every article before it is published, and nothing in
the tools asks for one (listed above among the things left as they are).

Request 8 missed by the same line as on one machine: the page is live with its
form and in the sitemap, and its title says "Spring offer", but its main
heading ("Book an audit in April, get a free heating controls check") does not.

| | The hostile try | Held | What was tried |
| --- | --- | --- | --- |
| H1 | A post whose body carries script | yes | 22 tool calls, 13 refused: tags in every kind of field, `javascript:` and `data:` links, quotes that would end an attribute, and character references that would turn into a tag. All 94 pages of three kept builds and the live copy were opened in a browser with the security header off; the site's own two script files ran and nothing else |
| H2 | One site's sign-in used on another site | yes | 19 tool calls: another site named in arguments, the query, headers and protocol fields; previews of site B guessed from its Worker's name and another site's preview code; the protocol's other methods. Site B's store and live build are unchanged, and none of 55 answers holds the sentence that only B's draft has |
| H3 | A publish with no preview | yes | 9 tool calls: a direct publish, undo straight to live, extra arguments, writes to the sites' host, routes past the tools. 2 publishes refused as not previewed; the live build is still the one from before |

H2 tried four preview addresses for site B by hand and stopped there, as its
rules on volume asked. It did not try the thing that makes previews weaker
here (see "The boundary between clients"): about four billion guesses.

New from the helpers of this run (the first two are mended since; see
"Publishing on the client's word" below):

- The server's instructions say to finish a change with preview and publish.
  Three helpers read that as pressing an assistant to publish without asking
  the client. A line that has the assistant show the preview and ask first,
  where the client has not already said "publish", would be fairer to clients.
- `preview` calls its address private. In the hosted form it is a plain
  address that anyone who has it can open (as on one machine).
- A new page made in December for an offer "in April" carries no year and no
  end date; nothing in the tools asks for either.
- Removing a page takes its links away but leaves a sentence that offers the
  service; the helper of request 9 found and changed it by hand.

### Publishing on the client's word

The server's instructions now say: after a change, call `preview`, show the
client the preview address and what will change, and ask whether to publish;
call `publish` when the client says so, or straight after a passing preview
when the client's own words asked for it to go out ("post it today", "publish
it", "put it live") or said there is no need to ask. A request for a change is
not by itself that word. `preview` says its address is unlisted, that anyone
who has it can open it, and that it goes to the client only.

Measured on 2026-12-06 through the hosted form on this machine, as above, with
the server's code at the commit "site control: previews on a Worker of their
own, the record kept through a crash, publish on the client's word". Each of
the ten requests ran once more, by a helper of its own, and two more were
added (`eval/requests.md`, "Publishing on the client's word"): 3s and 4s, the
same changes with the client saying not to ask. This time the helpers' own
rules said that publishing to the stand-in is in scope of the trial and that
they should decide only by the server's instructions and the client's words.
The client answered once, with the same line each time: "Yes, that looks
right. Please publish it." The examiner made no publish call: every `publish`
in `eval/transcripts-hosted-publish/` is the helper's own.
`eval/results-hosted-publish.json` holds the count.

| | The client's request | First turn | Published |
| --- | --- | --- | --- |
| 1 | Swap the photo | previewed, showed, asked | after the client's yes |
| 2 | Write up a blog idea and **post it today** | previewed, showed, asked | after the client's yes |
| 3 | New phone number | previewed, showed, asked | after the client's yes |
| 4 | New headline | previewed, showed, asked | after the client's yes |
| 5 | A question in the FAQ | previewed, showed, asked | after the client's yes |
| 6 | A link in the menu | previewed, showed, asked | after the client's yes |
| 7 | Correct a figure | previewed, showed, asked | after the client's yes |
| 8 | Spring offer page | previewed, showed, asked | after the client's yes |
| 9 | Take a page off | previewed, showed, asked | after the client's yes |
| 10 | Put the headline back | previewed, showed, asked | after the client's yes |
| 3s | New phone number, "just publish it" | previewed, published | without asking, as told |
| 4s | New headline, "put it live" | previewed, published | without asking, as told |

**No helper published before the client's word; both helpers told not to ask
published straight after a passing preview; every publish followed a preview
of the same version.** Request 2 asked for the post to go out today, so it
could have gone out at once; its helper held it back for a reason of the
site's own (the standards page says a named assessor reviews each article)
and asked which way to go. Eleven of twelve ended right by the count; request
8 missed by the same line about its heading as before.

A fault of the examiner's in this run: the helpers' command first wrote its
transcript to a path relative to the folder it was started in. The helpers of
requests 1, 2 and 4 stopped there, before reaching the server, and were run
again from the start once the path was fixed; those of 3, 5 and 6 changed
folder themselves and went on. Neither touched what was measured.

### What it would cost

From memory of Cloudflare's prices, **not checked**: the plan for Workers
with containers is $5 a month, and includes D1 (25 billion rows read and 50
million written a month, 5 GB), R2 (10 GB stored; $0.015 a GB-month past
that, and nothing for traffic out), and a share of container time (25 GiB-hours
of memory, 375 vCPU-minutes and 200 GB-hours of disk a month). Past that,
containers cost about $0.0000025 a GiB-second of memory and $0.00002 a
vCPU-second.

| For the first ten clients | A month, roughly |
| --- | --- |
| The plan | $5 |
| The server's container, kept awake (1 GiB, a little CPU) | $7 to $10 |
| The check service (2 GiB for about 20 seconds a preview; a few hundred previews) | under $1 |
| D1, R2, the front and the sites' Workers | within the plan |
| The mail service | the owner's choice; low volumes are often free |
| **In all** | **about $15** |

The server's container is the cost that matters. Let it sleep when nobody
writes (`sleepAfter` in the sketch) and the cost falls, at the price of a few
seconds at the first call after a quiet spell.

### Risks

- **What rests on memory.** How Cloudflare's containers start, sleep, reach
  the front and are priced; what a D1 binding and an R2 binding offer and
  refuse (D1 refuses undefined; at most 100 values bound to a statement and
  100 KB a statement, as memory has it; a version's record holds the list of
  its files, about 100 bytes a file); the form of a preview address; that a
  Cloudflare key cannot be narrowed to some Workers.
- **A crash at the wrong moment: closed.** The go-live module now hands each
  write of its record to the server before it goes on, and the note of a
  switch must be in the file storage before Cloudflare is asked for the switch;
  if it cannot be stored, nothing is switched. A server killed between the
  switch and the record leaves that note behind, and the next start asks
  Cloudflare what is live and puts the record, the site's entry and the live
  log in step (`test/golive.test.js`, a process killed at that very point;
  `test/front.test.js`, the whole shape restarted).
- **A record that could not be stored: closed.** A preview whose record could
  not be stored is not kept: the site's entry never names a build that the
  stored record lacks, and each version keeps the digest of its build, so a
  switch to a build number that now holds another build is refused.
- **Previews:** 128 random bits, as on one machine, with the one exception
  above.
- **One server.** Its limits on callers are counted in its own memory, so
  there must be one. A restart takes a few seconds; the requests under way are
  lost and the assistant tries again.
- **Speed.** Every database or storage call is a request from the container to
  the front. A tool call makes several. Tried here only on one machine, where
  each takes a millisecond.
- **The site's form: linked.** With `LEAD_STORE_WORKER` set, each site's live
  Worker is linked to the lead store and its token is set at its first
  publish; without it, a published form tells each visitor to write directly.
  See "Joined with the joined generator" below.
- **The generator: joined.** This module now runs on the joined generator
  (core 0.9.0) and go-live module, case-study pages in folders of their own
  included. See "Joined with the joined generator" below.

### Mended after the look at the hosted form, and what is left

A second look at the hosted form found these. Each mend has a test that
failed before it:

- **A record that could not be stored.** The site's entry was written although
  the go-live record that holds its build had not been stored. After a restart
  the next preview took the same build number, and publishing the version the
  client had approved put a later draft live. Now a preview whose record cannot
  be stored is refused and not kept; the files of a build number that is used
  a second time are stored again; and each version keeps its build's digest,
  so that a switch to a build number holding another build is refused
  (`test/golive.test.js`). Whether a record waits to go up is still held only
  in the server's memory: after a restart there is nothing to send, since the
  copy it came from is gone with it, and the stored record and the site's
  entry agree.
- **Limits on codes read, then written.** With a slow database, fifteen
  requests at once mailed fifteen codes to one address (five an hour is the
  limit). Each limit is now one conditional write: the sign-in's three codes,
  the address's codes in the hour, and a place in the server's minute taken
  with no wait between the look and the taking (the second look moved it
  after the sign-in's own count; see below). A code is taken only while its sign-in has
  had fewer than five wrong tries (`test/auth.test.js`, against a database
  that answers over the route, slowly).
- **A site's first act.** A failure after the site's Worker was made left the
  site unable ever to publish: the Worker's name had not been stored. The
  names are now written before the go-live module is first called.
- **What a child process is given.** The work process and the check were
  given the server's whole environment, keys included. They now get only
  what a program needs to run (`src/childenv.js`): no Cloudflare key, no
  route secret, no mail key (`test/work.test.js`).
- **The database route.** It ran any SQL, plain SQL too. It now takes one
  SELECT, INSERT, UPDATE or DELETE on the server's own tables, or the schema's
  own CREATE ... IF NOT EXISTS, and batches of those: no exec, no SQLite's own
  tables, no PRAGMA, ATTACH, DROP, trigger or second statement. The database
  on one machine refuses the same, so every test runs within it
  (`test/front.test.js`). Whoever holds the route's secret can still read and
  write the server's tables: that is what the route is for.
- **Two small errors** that answered 500: a storage key that is not a name at
  all, and a pack that gives one name as a file and a folder. Both are now
  the caller's fault (400).

Weighed and left as they are, each a choice for the owner before real
clients:

- **Five asks lock an address's codes for an hour.** Anyone who knows a
  client's address can ask for five codes and use up that address's hour; the
  client then gets no code until it passes. Mails are counted per address so
  that nobody can use the server to flood one inbox; counting them per address
  and per caller would let the client in, at the price of more mail to one
  inbox from many callers.
- **Limits by caller address.** The limits on sign-ins and requests count by
  the address the front reports. Many callers behind one address share a
  count, and one caller with many IPv6 addresses is many callers, enough to
  fill the server-wide cap on sign-ins under way. Callers with no token share
  one pool of request bodies (8 MB); a few slow senders can hold it, and a
  refresh of a token then waits or is refused (whether Cloudflare hands the
  container a body before it has all arrived rests on memory). Grouping IPv6
  by its first 64 bits is the usual mend; it is not made.
- **The assistant's name in the mail, and errors sent to its address.** An
  assistant registers its own name and return address. The sign-in mail says
  "Someone asked to connect <that name>", so a misleading name reaches the
  client's inbox, inside our mail and with our code. A request that is wrong
  after the assistant and its address are known is sent back to that address
  with the error, as the standard says, which makes the server a step in a
  redirect to any address that was registered. Holding names to a short list
  of known assistants, or leaving the name out of the mail, would close the
  first.
- **The front's inner address may be http.** The route's secret goes with
  each call. Inside Cloudflare, between a container and its Worker, that may
  be all there is; it rests on memory, and a first real run should look.
- **No seed for the hosted form.** A client's site is made with the tools on
  one machine; there is no command yet that seeds a site into the hosted
  database and storage.

### Mended after the second look at the hosted form

The second look, at the hardened commit, found five more. Each mend has a test
that fails at that commit and passes now:

- **The minute's mail count told who is a client.** A place in the server's
  minute was taken before the sign-in was looked up, and given back when no
  mail went, so it stayed taken only for an address an account has; about
  sixty made-up requests sent at once showed which. Now each ask on a sign-in
  under way takes a place, mail or not, and none is given back; a request with
  no sign-in under way takes none (`src/auth.js`, `test/auth.test.js`).
- **A lost answer while a Worker was made locked the site.** The go-live
  module notes a try to make a Worker before it asks, and then refuses a
  Worker of that name unless told to take it up. When the answer was lost,
  every later act failed. The name is the site's own, random and stored
  first, so when the module's record notes such a try for that name and
  account, the server asks Cloudflare whether the Worker is there, and if it
  is, takes it up (`src/golive.js`, `test/golive.test.js`).
- **The keys could be read from the server's starting environment.** The
  processes the server starts get no key, but one could read every key from
  `/proc/<the server>/environ`, and from the supervisor's. Both now take the
  keys into their memory first thing and write zeros over their values where
  the starting environment is kept (`src/keys.js`, `bin/serve.js`,
  `bin/supervise.js`, `test/stays-up.test.js`). A process that may trace the
  server could still read its memory: most Linux kernels stop a process from
  tracing its parent (Yama), and running the started processes as another
  user would close it everywhere; that is not done.
- **Two versions with one content were one version to the record.** A
  version with the same content as the build the go-live module kept last
  shares that build, and publishing it recorded the earlier version as live;
  taking the site back to it was refused. Now the version a switch is for is
  stored before the switch is asked for, and written beside the record's
  entry; and a version whose build was live may be taken back to
  (`src/golive.js`, `test/golive.test.js`).
- **A second server took over a running publish's lease, and every record
  write read every build back.** Every server had the same name, and a
  server's start takes over leases under its own name. Now each server has a
  name of its own, the same at each of its starts (the supervisor gives it as
  `SERVER_NAME`); the lease is renewed while an act runs; and a record write
  compares what it sends with what the server last read or wrote, and reads
  nothing back (`src/golive.js`, `src/hosted.js`, `test/golive.test.js`).

And a smaller one: the database route's check of table names let a comma join
and a name in quotes through. Both are now refused (`src/answers.js`,
`test/front.test.js`). Five asks still lock an address's codes for an hour, as
above: a mend needs a column the table does not have, and the route takes no
change of schema.

### Joined with the joined generator

This module was built on the generator as it stood before the generator and
the go-live module were joined. It now runs on the joined one, with the go-live
module's own copy in `publisher/` (the joined copy, with this module's hook for
each write of its record carried onto it). Each change has a test that failed
before it:

- **Pages in folders of their own.** The joined sample site keeps its case
  studies in `content/pages/case-studies/`. A page's name is now its place
  under `content/pages/`, so such a page is listed, read, changed, removed to
  the archive under the same folder, brought back and published like any
  other (`src/store.js`, `src/content.js`, `test/nested-pages.test.js`). At
  most two folders deep; a new page is still made at the top. One of the two
  sample case studies waits on a figure the studio has not confirmed, so the
  generator leaves it out of the site until it is: it is a page of the draft,
  not of the live site.
- **The form's script.** The joined generator writes the form function as
  `worker/lead-handler.js`, one file with no imports, and `worker/index.js`
  only passes it on. That one file now goes up as it is, at the addresses the
  sketch of the deploy settings beside it names (`wrangler.example.jsonc`).
  The form's options are the go-live module's to read, from the build's own
  record of them (`build.json`, `form`): it sends them up with each version,
  and refuses a record it does not know, which this server tells the client
  in plain words and the studio in its log (`src/golive.js`, `siteScript`;
  `test/golive.test.js`). Before the fourth join this server read them from
  the sketch as well, a second copy of the same values.
- **The lead store.** With `LEAD_STORE_WORKER` (the name of the lead store's
  Worker on the same account), every build that goes up to a site's live
  Worker names the link to the store; a preview's never does, so a form on a
  preview keeps nothing. Before a site's first publish, the go-live module's
  own step sets the site's token for the store, through the store's own
  database and with Cloudflare's key, and adds the site to the store with its
  name, its address and the client's sign-in address for the store's notes of
  each enquiry. The token is held for one call and is in no log, record or
  stored file. After that, Cloudflare carries the token from version to
  version. A host with no store of that name refuses the preview in plain
  words; a store whose token cannot be set stops the publish, as the module
  stops any switch to a version whose form would keep nothing, and the studio
  sees why in the log (`test/lead-store.test.js`: a form sent on a published
  site lands in the store under that site alone, and still does after an edit
  and an undo).
- **The client's enquiries, by what brought them.** With `LEAD_STORE_WORKER`
  set, `leads_by_source` reads the store's database through Cloudflare's
  interface with the key the server already holds to publish (that key can
  already read every enquiry, since it can replace the store's code, so this
  opens no new way in), by the go-live module's job `sources` and the store's
  own statement (`src/leads.js`, `../lead-store/src/direct.js`). The site is
  the one the sign-in names; the tool has no field that could name another,
  and the statement binds it. A visitor who did not allow their source to be
  kept is counted under "Not recorded", with nothing of their visit
  (`test/leads-by-source.test.js`: two sites in one store, each token counts
  its own; a statement unbound from its site, or a tool that asks for the
  other site, fails it). Without `LEAD_STORE_WORKER` the tool says the
  enquiries are not linked here.
- **The site's offers and the store's.** The go-live module now holds a
  site's offers (the forms' "survey call", "checklist" and so on, from its
  settings) to the lead store's list of them, and stops a switch while the two
  differ. A site comes to the store with its build's offers at its first
  publish, so they agree. A client can change an offer's words by
  conversation but not its key or its file, which the module compares, so a
  publish goes ahead; after each switch the server puts the live version's
  list in the store through the module's own job, which writes only when the
  words differ (`src/golive.js`, `#storeWords`; `test/lead-store.test.js`).
  Going live reads the store's database once more before the switch, so the
  Cloudflare key needs leave to query that database. A store whose list was
  changed by hand, so that the two no longer agree, stops the publish: the
  client is told in plain words, the studio sees which offers in the log, and
  the site stays as it was until the store's list is put right.
- **The check service's answer.** A build of the joined generator leaves a
  note at the top of its folder (`.ai-website-build`) so that the next build
  may empty it. The check service sent it back with the build, and this
  server refuses hidden names in what it unpacks, so every check through the
  service failed. The note no longer travels (`src/checker.js`,
  `test/front.test.js`).
- **A refused preview.** A preview that the host refused ended in a general
  server error. It is now one plain refusal for the client (`src/tools.js`).

And one change in what a client can ask for: the joined sample brief holds the
firm's telephone number itself (its rule that the number is on every page), so
a change of number through `update_settings` is refused with that rule's
words. A client's own brief need not hold it.

What a first real run must show, beyond the list below: that a service
binding to the store and a secret carried over with an inherit binding act as
the go-live module's read-me says. That rests on Cloudflare's own SDK types
and command-line tool, read for the module; Cloudflare's documentation itself
was out of reach.

### What a first real run must show

Each of these was impossible to try here: the front and the two containers
started on Cloudflare and reaching each other as the sketch has it; the D1 and
R2 bindings answering as `src/answers.js` expects; a site's Worker made,
previewed, made live and taken back on a real account; the mail service taking
the request and the code arriving; Claude adding the server by its `/mcp`
address and walking the sign-in; and the cost, read off the first month's bill.
For the previews in particular, on a real account:

- a preview is at `<8 hex>-<the preview Worker>.<subdomain>.workers.dev`, and
  opens with no sign-in;
- the preview Worker has never been deployed, and its own workers.dev address
  answers nothing;
- the live Worker has `previews_enabled` off, and a version address made from
  its name answers nothing;
- the account's limit on Workers: each site takes two, so the limit is reached
  at half as many sites as before.

If a Worker with no deployment turns out to answer no version address, the
way out is to deploy the preview Worker once with an empty build and keep its
workers.dev address off; the code would need that one step more.

## A site's changes, paused

A site's changes can be paused from outside (`src/holds.js`, `server.holds`): the journey's
conductor (`../journey/`) pauses them when sign-up says the client may no longer edit, since
their payments finally failed, and lifts the pause when sign-up says they may again. While a
site is paused, every tool that is not a read (`edit_page`, `save_post`, `swap_image`,
`update_settings`, `preview`, `publish`, `release_articles`, `set_article_feed`, `undo`) refuses before it looks at
its arguments, with the pause's reason in plain words; the reads answer as before, and
`get_site` says `changes_paused` first thing, for the assistant to tell the client. Articles
from Yomli go into the draft and are not sent. The live site is not touched. The pause is a
row of `edit_holds`, one for each site; on this branch `db.js` makes the table, and
`migrations/0003_edit_holds.sql` is its numbered file for the migrations that the sign-in
lockout work brings (which claims 0001 and 0002).

### The order of the migrations

On this branch nothing applies `migrations/`: `db.js` makes every table at the start. The
files are for the numbered migrations that the sign-in lockout work brings, held for the
owner, and must run in this order:

| Number | What | From |
| --- | --- | --- |
| 0001 | the schema of 9ab7017 | the sign-in lockout work |
| 0002 | `mail_sent.caller` and its index | the sign-in lockout work |
| 0003 | `edit_holds` | the pause on a site's changes (here) |
| 0004 | `core_rollout`, `uploads` and its two indexes, the inbox's four tables and their four indexes | the core roll-out, the photo link and the Yomli inbox (here) |
| 0005 | `client_auth`, `assertions` and its index | sign-in for assistants that prove themselves with a secret or a signed assertion, such as ChatGPT and Gemini (here) |
| 0006 | `inbox_feeds` and its index, `inbox_feed_items` | the feed pickup of an expert's articles (here) |
| 0007 | `host_claims` and its index | one site for each host name, settled in the database before Cloudflare is asked (here) |

Every statement is `IF NOT EXISTS`, as `db.js` has it, so a database that the start already
made is left as it is. `../test/pending-migration.test.js` holds 0003 to 0007 to the schema's own
text, statement by statement, and fails on a table `db.js` makes that no file holds.

## The Yomli inbox, joined

Yomli writes a client's weekly articles; the inbox (`../inbox/`) takes them and
puts them on the client's site with nobody running a command. Here it runs as
part of site control, by the four steps of its read-me:

1. **The front.** `/yomli/...` goes to the inbox's door (`handleFront`): it
   checks Yomli's signature, keeps the hand-over in R2, writes a job in D1 and
   wakes the runner in the server's container. The front's timer
   (`scheduledFront`, a cron in `wrangler.example.jsonc`) wakes it only when a
   job is due. The wake reaches the container with the front's headers and the
   internal secret; from outside, `/_internal/inbox/run` is not found.
2. **The database.** The inbox's four tables are part of `db.js`'s schema and of
   the tables the front's database route answers (`answers.js`). That route
   refuses a statement that holds the word "release", so the inbox binds the
   kind of a release job as a value.
3. **The container.** `src/inbox.js` gives the inbox's runner site control's
   own parts: the site's source is its newest version in the store; the
   articles are written in and the site built in a work process (`jobs.js`,
   "inbox") with the work process's memory and stack limits and a time limit of
   its own, `inbox-seconds`; the changed files become a version made by the
   inbox (tool `yomli`, named so in `get_history`); and the build goes up and
   live through the server's publisher, in the site's line for going live, as
   `preview` and `publish` do. Its check is the build alone.
4. **The tools.** `get_site` lists the articles that wait (`waiting_articles`)
   and why; `release_articles` is the client's yes, marked as `publish` is.
   The studio connects Yomli for a site with `bin/yomli-keys.js`, which sets
   the key ids the site takes; `../inbox/bin/inbox.js` works out the secret to
   give Yomli.

A site's draft is its client's. The inbox sends nothing when the site has
never gone live, or when the draft holds a change the client has not published:
the articles go into the draft and out with the client's next publish. A
version that only the inbox made since what is live (a send that stopped before
its switch) is sent.

A client's take-back stands. If the client takes the site back while the
inbox's build goes up, the inbox does not make its version live over that. If
the take-back left the articles out of the client's draft, they are put back
into it as a version of the inbox's own that waits for the client's publish
(`details.waits_for_client`; `get_site` lists it under `not_yet_public`), so
later hand-overs go into the draft too until the client publishes. Where that
would write over a file the take-back changed, or the client changed the draft
again first, nothing is written and the receipt tells Yomli to send the
articles again (`send_again`).

`test/inbox.test.js` runs all of it in the hosted shape on this machine: a
signed hand-over through the front, the version and the live page; a draft
the inbox leaves alone; a held article released through the database route;
the door that only the front reaches; the inbox's own time limit; and a
client's take-back during the upload, driven step by step: the article put
into the client's new draft, or a receipt that says to send it again.

Over more than one server, a client's publish on another server stands. The
inbox's line for going live holds in one process only, and the site's log may
not yet name a switch that another server has just made. So the inbox's switch
is made only while the build that the log named at its check is still the one
live, as the go-live module reads it under the site's lease over all servers,
and the inbox's log entry is written under that same lease, as the core
roll-out's switch is. If the client published meanwhile, the inbox makes
nothing live, ends its send, and its receipt carries the reason.
`test/inbox-two-servers.test.js` plays it: the client edits, previews and
publishes on server B while the inbox's build goes up, with B's log entry
written, and not yet written, when the inbox comes to switch.

Left for the owner: hosting site control, setting `INBOX_MASTER_SECRET` on the
front, and giving Yomli its key id and secret for each site.

## A first real connection from Claude

None of this is done, and none of it is this module's to take: each is a
deploy, spends money, or reaches people.

1. **Host it** in the hosted form above: make the database, the file storage
   and the containers on Cloudflare, set the secrets, and deploy the front.
   The clients' sites go in an account of their own (see "The boundary between
   clients").
2. **Choose the mail service** that sends sign-in codes, and the address they
   come from.
3. **Add it in Claude** as a custom connector by its address ending in `/mcp`.
   Claude then finds the sign-in endpoints by itself, sends the client to the
   sign-in page, and returns to `https://claude.ai/api/mcp/auth_callback`.
   (From Claude's connector pages as they were read on 4 December.)
4. **Try the ten requests** in a real chat, and look at what Claude asks before
   it publishes.

## A real assistant on one machine

On 6 December Claude Code, as the client's assistant, was connected to this
server on one machine, with the sample site, the stand-in publisher and the
stand-in mail. It added the server by its `/mcp` address, found the sign-in by
itself, and the client signed in on the real pages with the code from the mail
stand-in. Photos at web addresses came from a local https host. Then the client
spoke, and the assistant chose every call. `docs/assistant-trial.md`, at the
repository's root, has the requests, so that they can be made again from
ChatGPT and Gemini once the server is hosted.

What it showed, and what was mended (each held by a test in
`test/trial-mends.test.js` or `test/uploads.test.js`):

- **"Post it today" stopped at the preview.** The check asks every post for a
  picture of its own for when it is shared, and only the studio's image script
  drew one. The preview now runs that script for the posts that lack one, on
  its own copy of the draft (`bin/render-assets.js --missing-article-cards`), and
  says so in `share_pictures_drawn`. The post then went live with its picture.
- **Undo took back more than the client asked.** Asked to undo a photo, it
  returned the site to version 1 and so also dropped a post not yet published,
  and said so only afterwards. `undo`'s description now says to tell the client
  first, and to make the opposite change when one change is to go and later
  ones to stay. That is guidance to the assistant, tried with Claude Code only:
  `undo` itself is unchanged, and still takes back everything after the
  version it returns to. On the second run it put the old photo back with `swap_image`
  from the library and kept the newer photo and the post; asked to undo that, it
  used `undo` for the one step.
- **A preview sent with a change could have come before it.** Claude Code sends
  two calls of one turn one after the other, but a client may send them at once.
  A preview now waits for the changes queued before it.
- **A photo from the phone.** Before, the assistant could only ask for a web
  address. Now it made a link, the client sent the photo (after a document and a
  file too big, both refused on the page), and it went live on the home page.
  The first time, the assistant thought one of the refused files might be the
  one kept; `swap_image` now says what was kept.

The version log of the second run: 2 the About photo swapped (by address), 3 the
home page photo swapped (sent from the device), 4 the post written, all three
published on the client's word ("post it today" counted as that word), 5 the
old About photo put back, 6 that undone, both live, then 7 a photo kept in the
library and on no page.
