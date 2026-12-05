# Site control: a client runs their site by talking to an assistant

A client connects an assistant (Claude first, then ChatGPT, then Gemini) to this
server and says what they want: "swap that photo", "write up this blog idea and
post it today". The assistant calls the server's tools; the server changes the
site's content, builds it with the generator, checks it, and makes it public.

This is a prototype that runs on one machine. **Nothing here is deployed, no
real assistant account has been connected, and it calls nothing on Cloudflare
or Stripe.** The sample site is invented.

It is a module of its own. It uses the generator in this repository exactly as
it is (`core/` to build, `bin/check.js` to check) and changes no file outside
`mcp-server/`.

## What is built, what is a stand-in, what is missing

| Part | Where | State |
| --- | --- | --- |
| Versioned content store for one site | `src/store.js` | Built. Files on disk stand in for a database and file storage. |
| The thirteen tools | `src/tools.js`, `src/edits.js` | Built. |
| The door for text (no markup, no script) | `src/text.js` | Built, with the generator's own escaping as a second lock. |
| A photo by web address | `src/images.js` | Built. An upload link is missing (see below). |
| MCP over HTTP, specification 2026-07-28, and the older handshake | `src/mcp.js` | Built; proven with both reference clients. |
| Sign-in for a remote server | `src/auth.js` | The flow is built. The client's own login is a stand-in (a one-time code). |
| Preview, publish, take back | `src/publisher.js` | The interface is built. The publisher behind it is a stand-in that copies folders. |
| One server process | `src/server.js`, `bin/` | Built for one machine. A hosted form is missing. |
| A real connection from Claude, ChatGPT or Gemini | | Not tried: it needs a public address, which means a deploy. |

## Run it

It needs Node 22 and, for the full check and the browser tests, Playwright with
Chromium (the generator's check needs the same).

```sh
npm ci                      # at the repository root: the generator
cd mcp-server && npm ci
npm test                    # 73 tests, about two minutes

node bin/seed.js  --data ./data --site larkfield --account acct-1 --timezone Europe/London --live
node bin/serve.js --data ./data                    # http://localhost:8787/mcp
node bin/token.js direct --data ./data --account acct-1 --site larkfield   # a token for a local trial
```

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
| `edit_page` | Change, add, remove or restore a page; the home page's sections | writes the draft |
| `save_post` | Write, change or remove a post | writes the draft |
| `swap_image` | Replace a picture, or add one, from a web address or the library | writes the draft, open-world |
| `update_settings` | Contact details, menu, footer, people, topics, form wording | writes the draft |
| `preview` | Build the draft, run the generator's check, return a version number, a private address, what differs from live, and the check's result | writes (a build), not destructive |
| `publish` | Make one previewed version public | destructive, open-world |
| `undo` | A new version equal to an older one; with `make_live`, the live site goes back too | destructive, open-world |

Two departures from the plan, both on purpose. `publish` and `undo` carry the
destructive and open-world marks, although nothing is ever deleted: they are
the two acts that change what the public sees, and those marks are what make an
assistant ask the client first. And there is a thirteenth tool, `find_text`,
because "is the old number gone everywhere?" needs it.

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
  (`test/hostile.test.js`: 433 refusals over every text field). That door is
  the first lock. The second is the generator, which escapes what it is given:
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

## Sign-in

Built, to the authorization part of the MCP specification:

- the server's metadata as a protected resource, and a `401` with a pointer to
  it for a caller without a token; `403` with the missing right when a token
  may not do something;
- the authorization-code flow with PKCE (S256 only) and the `resource`
  parameter; the issuer is named in the answer, and both reference clients walk
  the whole flow in the tests;
- an assistant identifies itself by its published identity document, or by
  dynamic registration for those that still use it;
- a consent page where the client sees which assistant asks, for which site,
  and can leave "publish" unticked;
- access tokens of one hour, refresh tokens that are replaced on use (a reused
  one cuts the connection), and revocation; tokens are stored only as hashes.
  One exception: Google's assistant asks that a refresh token is kept, so for
  a client whose return addresses are all Google's the token stays and its
  life is extended instead;
- `bin/token.js list` and `cut-off`: what the client's account page will show.

Stand-ins:

- **The client's own login.** On the sign-in page the client types a one-time
  code that the studio issues on the command line (`bin/token.js signin-code`).
  The product's real login (an emailed link, or a password) takes its place.
- **Storage.** One JSON file for sign-in records; folders for sites.
- **One site per account.** The consent page lists the account's sites; the
  sample data has one each.

Missing, and not provable on one machine:

- a real connection from Claude, ChatGPT or Gemini (each needs the server on a
  public https address);
- the assistants' own rules for listing a connector in their directories;
- rate limits that hold across several server processes (they are per process).

## The photo

A tool receives text. A photo that a client drops into a chat does not reach a
connector's tool as a file, so `swap_image` takes a photo two ways: by web
address (`from_url`) or from the site's library (`from_library`), and always
with a description of what it shows. The fetch refuses private and internal
addresses, follows redirects by hand, and accepts only JPEG, PNG, WebP or GIF
by their own first bytes, up to 8 MB.

What an upload link would need, so that a client can use a photo from their
phone:

1. a tool, say `request_upload`, that returns a one-time address valid for a
   few minutes and bound to the client's site;
2. a small page at that address where the client picks the photo; the assistant
   shows them the link;
3. storage for what arrives, with the same checks as a fetched photo, and the
   picture then appears in the library for `swap_image`;
4. a size limit and a count limit for each site, and removal of uploads that
   were never used.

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
and a bare space that could end an attribute into every text field (47 fields
take them, and the text reaches every page), then reads every tag of every
built page the way a browser does. No tag gains an attribute.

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
machine. That hesitation belongs to the trial, not to the product: in a real
chat the assistant's own app asks the client before it calls a tool marked as
this one is.

## What the generator would need (noted, not changed)

This module was built on the generator as it stood in pull request 1. Its
mend, pull request 3, was opened while this was being built. On a scratch copy
that joins the two, never pushed, all 73 tests of this module pass, so the two
can go in together.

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

## A first real connection from Claude

None of this is done, and none of it is this module's to do:

1. **Host it** on a public https address on port 443. As built, the server is
   one Node process with files on disk; on Cloudflare the store becomes a
   database and file storage, the check becomes a build service, and
   `LocalPublisher` gives way to the real publisher behind the same three acts.
2. **Give clients a real login** in place of the one-time code.
3. **Add it in Claude** as a custom connector by its address ending in `/mcp`.
   Claude then finds the sign-in endpoints by itself, sends the client to the
   sign-in page, and returns to `https://claude.ai/api/mcp/auth_callback`.
4. **Try the ten requests** in a real chat, and look at what Claude asks before
   it publishes.
