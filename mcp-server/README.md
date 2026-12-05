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
npm test                    # 88 tests, a little over three minutes

node bin/seed.js  --data ./data --site larkfield --account acct-1 --timezone Europe/London --live
node bin/serve.js --data ./data                    # http://localhost:8787/mcp
node bin/token.js direct --data ./data --account acct-1 --site larkfield   # a token for a local trial
```

The server ends by itself in one case only: with exit code 70, after a fault
that nothing in it handled (see "The rules it keeps"). Run it under something
that starts it again.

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
the two acts that change what the public sees, and the marks say so to the
assistant's app. An app can use them to decide when to ask the client first.
Whether it asks depends on the client's own settings and their organization's,
so the marks invite that question and do not make it; the server does not rest
on it. And there is a thirteenth tool, `find_text`, because "is the old number
gone everywhere?" needs it.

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
  tries each way that was found (see "After the first review" and "After the
  second review").
- **A text is bounded twice, and a site once.** A text may be 60,000
  characters long as it is sent, and the addresses and titles of its links and
  images, counted at every place they are used, may come to no more than
  that: a link named once and used a thousand times is built a thousand times
  over. The pages and feeds of a whole site, as built, may take 16 MB (the
  sample site takes less than 1 MB; `limits.builtBytes` of `startServer`
  sets another figure). A change that would pass either limit is not saved.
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
with a description of what it shows. The fetch refuses every address that is
not a public one (for IPv6: outside the block handed out to the world's
networks, or in a part of it set aside for something else), connects to
exactly the address it checked, follows redirects by hand, and accepts only
JPEG, PNG, WebP or GIF by their own first bytes, up to 8 MB. The whole fetch,
from the name's lookup to the last byte, has 15 seconds; an assistant's
identity document during sign-in is fetched the same way and has 5.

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
and limits), and tried what they found. The generator in `core/`, which runs
inside the server on every write, has no child process, timer, stream or
promise chain of its own. Found, mended and tested:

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
work and not listed in this file.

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
whose heap Node holds to 256 MB (`--max-old-space-size=256`). On the old code
the process ends on the first; now each is one refusal in under a tenth of a
second, nothing is stored, and a link named once and used forty times is taken
as the ordinary writing it is. That flag bounds Node's heap and not the whole
process, so I also tried it by hand with a true limit on the process, 1 GB
and 512 MB in all: the system killed the old code, which no guard can catch,
and the new code refused, also with 256 MB in all.

**What else can make a text build into far more than was sent.** I read the
generator's Markdown reader and what it writes a text into (the page, the two
feeds), and saved the densest text of each kind of Markdown, just under the
limit, to a server with that heap limit. Naming a link or a picture once and
using it many times is the only form that multiplies. Every other form grows
by a fixed factor: of what the door still takes, the largest is about 75
times the text sent, some 4 MB of pages and feeds, and the server held each
one. Two more things came of it:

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
  killed without that. So 16 MB fits a host of 512 MB or more; a smaller
  host needs a smaller figure and a heap limit.

**Not done: the build in a process of its own.** With its own memory limit,
such a build would turn any text that builds too large into a refusal,
whatever the cause, also a cause nobody has found. It is not a small change:
a process for every change (about 0.1 seconds on top of a build of 0.3), a
new boundary whose own faults need handling and tests, and no decision yet
on whether the hosted form can start a process at all. It belongs to making
this ready to host. Until then a kind of text that multiplies and that nobody
has found could still use up the memory during a build.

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

## What the generator would need (noted, not changed)

This module was built on the generator as it stood in pull request 1. Its
mend, pull request 3, was opened while this was being built. On a scratch copy
that joins the two, never pushed, all tests of this module pass (73 at the
commit of the measured runs, 83 after the first review's mends, 88 after the
second's), so the two can go in together.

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
