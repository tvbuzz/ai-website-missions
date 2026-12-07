# The inbox: Yomli's articles go live with no person

Yomli writes an expert's weekly article. The inbox takes it from Yomli in one signed request, keeps it, writes it into the client's site, builds the site and hands the build to the go-live module, which makes it live. Nobody runs a command.

```
Yomli ──signed POST──▶ the door (a Worker route)      keeps the article (R2), a job (D1), answers 202
                          │ wakes
                          ▼
                       the runner (site control's container, Node)
                          1. the site's source            (sites.js)
                          2. the article written in, tried in a build first, or held
                                                          (core/articles-in.js)
                          3. the source kept
                          4. the site built to publish    (core)
                          5. a new version, made live     (the go-live module, publisher/)
```

**Nothing here has touched Cloudflare.** The tests run the door, the runner, the generator and the go-live module end to end, with stand-ins for D1, R2, the Worker's `waitUntil` and Cloudflare's interface (the go-live module's own fake). Cloudflare's pages were out of reach when this was written; what rests on memory is listed under [What a first real run must show](#what-a-first-real-run-must-show).

## Why this shape

A site is static files on a Worker. That Worker cannot rebuild its own pages: the generator needs Node, a file system and its libraries. So three things are needed, and each is one that site control already has:

| Needed | Used | Why not something else |
|---|---|---|
| A door on the web | one more route on site control's front Worker | A Worker per client site would be a deploy per site and a secret per Worker. One route serves every site; the site is in the path. |
| A place to keep the article and the job | site control's D1 database and R2 storage | Already bound to the front. Four small tables, one file per hand-over. |
| A machine that builds | site control's container, which builds and publishes already | A second container, or a build service elsewhere (GitHub Actions and the like), would be a second place to keep secrets and sites. The sites live in site control's store; the build goes where they are. |

The door answers Yomli at once and leaves the work to the runner: a build and an upload take seconds to a minute, and Yomli need not wait on them, nor send again because it waited too long.

## How Yomli calls it

One request per hand-over:

```
POST https://<site control's address>/yomli/v1/sites/<site>/articles
Content-Type: application/json
Yomli-Key: k1
Yomli-Timestamp: 1765094400
Yomli-Nonce: 3q2-7wEXAMPLEnonce_x
Yomli-Signature: v1=<64 hex digits>

{ "articles": [ { "id": 9001, "account": "...", "title": "...", "body": "...", ... } ] }
```

- The body is one article, a list, or `{ "articles": [...] }`, each in the shape of `core/schema/yomli-article.schema.json`. At most 2 MB, and the core takes at most 100 articles in one.
- The signature is HMAC-SHA256, with the site's own secret, of these six lines joined by `\n`: `v1`, the timestamp (whole seconds), the nonce, the method, the path exactly as sent, and the SHA-256 of the body in lower-case hex. `src/send.js` is a reference sender in a few lines; `src/sign.js` says it in full.
- **Replay protection.** The timestamp must be within 300 seconds of the inbox's clock, and a nonce (16 to 64 of `A-Z a-z 0-9 - _`) is taken once per site; nonces are kept for longer than the window. A caught request sent again is refused (409); one changed in any part is refused (401).
- **Answers.** 202 `{ receipt, state: "received" }`. If Yomli gets no answer, it sends the same articles again with a new nonce and time: the same bytes for the same site within a day get 200 and the first receipt, and no second job. 401: the key, the secret or the clock is wrong (it does not say whether the site exists). 409: the nonce was used before. 400: no article in the body, or one with no `id` or `account`. 413: too large. 429: the site has 20 hand-overs that have not been dealt with yet, so one site's key, used or leaked, cannot keep the other sites waiting.
- **What became of it.** `GET /yomli/v1/sites/<site>/receipts/<receipt>`, signed the same way (the body's hash is that of nothing). It says `received`, `working`, `retry`, `done` or `failed`, and for each article `live`, `updated`, `held` (and why), `kept` (the client changed that page, so it is not written over), `unchanged`, `refused` (and why) or `send_again` (and why). `send_again` means the article is not kept anywhere it would go live from: send it again. The receipt then also lists those ids under `send_again`.
- **Keys.** Each site has its own secret, so a secret that leaks lets its holder hand articles over for that site only. Secrets are not stored: each is worked out from the inbox's one master secret, the site and a key id (`node inbox/bin/inbox.js secret <site> <key id>`). A site lists the key ids it takes (`setSiteKeys`); to change a key, add the new id, give Yomli the new secret, then take the old id off. Never use a key id again: its secret would be the old one. Give each place the inbox runs (a trial, the real one) its own master secret: the host is not in the signed text, so a request caught at one could be sent to another that shares the secret, within the five minutes.

## What the runner does, and when it does not send

- **Live on arrival, or the client's yes.** As the site's settings say (`site.json`, `yomli.publish`, per site and per expert). An article that waits for the yes is held in the site's source and nothing is sent; the yes is a release job (`addRelease`), which site control's approval will write.
- **Tried in a build first.** An article the site would not build to publish with is held, with the build's reasons, as the import does by hand.
- **A draft site is not sent.** The article waits in its source for the site's first publish.
- **The source is kept before anything goes out**, so the site's source is never behind what visitors see. Before it is kept, a mark is set for the site that a send is under way; it is cleared once a version is live. If the go-live fails, or the runner stops, after the source is kept, the job is tried again (after 1, 5 and 30 minutes, then 2 hours; five tries in all), and any job that finds the mark sends the build, though the article is written already. The go-live module sends nothing for a build that is the same as its latest version.
- **The receipt says live only for what was sent.** An article written in to go live, that the job did not send (a draft site, a client's draft that holds changes they have not published, a site whose changes are paused, or a client who changed what is live while it went up), is `held` on the receipt, with why: it waits in the draft for the client's publish, and Yomli need not send it again.
- **Only an article that went live sends anything.** A job that only holds, refuses or keeps articles, and finds no mark, leaves the live site alone, so it never undoes a version the client chose since.
- **A client's take-back stands.** If the client takes the site back (or publishes) while the build goes up, the switch is refused and what is live stays theirs. If their take-back left the articles out of their draft, the articles are put back into the draft as a version of their own, which waits for the client's publish (the receipt says `held`, in the client's draft). Where that would write over a file their take-back changed, or the client has changed the draft again since, nothing is written, and the receipt says `send_again`. The same holds when only the client's draft was taken back and the article went live: it is put into the new draft too, so their next publish keeps it.
- **A fault no retry mends** (the site's settings for Yomli are wrong, the hand-over's file is gone) fails the job at once, with the reason, in the receipt.
- **A site's jobs run one at a time, in the order they came.** A job that waits for a retry holds back the later jobs of its site, so an older version of an article never comes after a newer one. Different sites do not wait for each other.
- **Leases.** A job is held under a 15-minute lease. A runner that stops leaves a lease that runs out; the job is taken again, and that counts as a try, so a hand-over that stops the runner every time fails after five. Before it keeps the source and before each step of the go-live, the runner makes sure the job is still its own: one slower than its lease does neither.
- **The timer.** The front's scheduled run wakes the container only when a job is due, so a quiet week keeps the container asleep.
- **Social images.** The runner draws none (that needs a browser); a page from Yomli shares the site's own image until one is drawn.

## Articles from a feed, with nothing sent from Yomli's side

Nothing on Yomli's side sends to the door yet, and its code is not ours to change. So a site can also name a feed of its expert's articles (RSS 2.0, Atom or JSON Feed, wherever the expert's long articles are published), and the inbox fetches the new ones itself.

```
the front's timer (every 5 minutes)
   └─ feeds that are due (each read every 6 hours)          feeds.js
        1. each hop's name looked up and checked, then
           fetched, bounded                                  feed-fetch.js, feed-dns.js, feed-ip.js
        2. read as RSS, Atom or JSON Feed                    feed-parse.js
        3. each item never seen before, as an article in Yomli's shape,
           credited to the expert's account                  feed-pickup.js
        4. kept by the door's own step: one file, one import job,
           the runner woken                                  receive.js, keepHandOver
   └─ then the runner, as for any hand-over: cleaned, tried in a build, held or live
```

- **Where it is set.** Per expert of a site (an account its `site.json` names under `yomli.experts`), in the inbox's tables: `setFeed`, `clearFeed` (`feeds.js`), or by conversation with site control's tool `set_article_feed`. The address must be https, on a named public host, on the usual port.
- **The same path as a hand-over.** The pickup writes no article itself. It makes the feed's new items into one hand-over and keeps it with `keepHandOver`, the step the door uses for Yomli's signed requests. From there it is the runner's job, step for step: the core's cleaning (no script, frame, form, attribute, picture or SVG; only https links stay links), the trial build, the hold for the client's yes where the site asks for it, the credit to the expert the site names (never to a name the feed gives), the receipt.
- **Once.** Each item is known by its own id (RSS `guid`, Atom `id`, JSON Feed `id`), else its link, and by the expert: `feed-` and 32 hex digits of a hash of the two. An item that was ever seen is written down (`inbox_feed_items`) once its hand-over is kept, and never taken as new again: not after the client takes the site back or takes the article off, and not after the feed is cleared and set again. An item with neither id nor link is passed over.
- **Edits.** An item seen before whose title, body or summary changed is handed over again marked `update_only`. Like Yomli's newer version of an article, it changes the page the site has (live or held), unless the client changed that page; it is never written in where the site has no such article any more (`local.js`, `importWithEdits`: refused, with the reason).
- **A new address, a refused item, a date ahead.** The first reading of a new address set for the same expert also takes only its newest ten items, as below. A moved feed often gives the same articles new ids (a new platform, say): each such article takes the page the site has for it, found by its address and its title or its words, among the pages the feed brought, so it makes no second page, and the feed's later edits reach that page (`core/articles-in.js`, `movedFeedPage`). Where no page or two pages match, the ids decide, so items of one feed that share an address (a feed that links each item to the author's page) stay a page each. A failed reading says whether the address was ever read; one kept before that was said, with no such mark, counts as read before where the expert has items seen. An item whose first hand-over the inbox refused (an empty title, say) is handed over again as new once the feed changes it. A date later than the day after the reading is not believed: the item is dated the day it was read.
- **The first reading** of an expert's feed takes its newest ten items; the older ones are written down as passed and never come. One reading hands over at most twenty articles and 2 MB; what is left is read again ten minutes later, with no etag, so that the server sends the feed in full.
- **What a stranger's feed cannot do.** An address must be https on the usual port, with no user or password (not even an empty `@`), on a named host: one written as a number in any form (decimal, octal, hex, short, IPv6, mapped) or a private name (`localhost`, `.local`, `.internal` and others) is refused. Before each hop is fetched, the first and every redirect (three at most) alike, its address is checked by the same rules and its name is looked up over https (`feed-dns.js`, a DNS-over-HTTPS resolver reached through the Worker's own fetch); if any address it leads to is not public, it is refused unasked (`feed-ip.js`: IPv4 less private, loopback, link-local, shared, reserved, documentation and cloud metadata blocks; IPv6 global unicast only, with an IPv4 address it carries judged too). A lookup that fails is a refusal. A redirect to another host is followed when that host passes all of this. At most 2 MB is read, whatever the server says, and the whole fetch has 15 seconds. The XML reader keeps no recursion, reads elements at most 64 deep and 60,000 in all, and never expands an entity of a document type; JSON is read field by field. On this machine a feed near the size limit (200 items, 1.8 MB) took 5 ms and 4 MB to read; the costliest kind that is taken, 200 Atom entries written as 57,000 elements, 0.15 s and 28 MB; a JSON Feed nested half a million deep, 0.07 s and 28 MB (no item); a feed nested 200,000 deep is refused in 1 ms.
- **The timer.** The front's existing cron trigger (`*/5 * * * *`) runs the pickup before it looks for jobs that are due, so a feed's article wakes the runner in the same run. At most ten feeds are read in one run. A feed that fails is read two, four, then eight times less often. A pickup by hand: `pickUpFeeds(env, { fetch, now, site })`.
- **The database.** Two tables, `inbox_feeds` and `inbox_feed_items`, in site control's schema and its numbered migration `0006_inbox_feeds.sql`.
- **What the check cannot close.** The fetch looks the name up again on the platform's own resolver, so a name that answers a public address to the check and a private one a moment later (DNS rebinding) is stopped only by the hosting's own refusal of private networks. That, and `redirect: 'manual'` giving the redirect's own answer in a Worker, rest on memory of Cloudflare's pages; a first real run must show them.
- **One article, one page, by either route.** Each feed article carries the item's link as its `url`, and `via: "feed"`. Yomli's own hand-over may carry `url` too. Two articles of one expert whose addresses match once normalised (no scheme, `www.`, closing `/`, fragment or tracking marks) are one article: the route that brought it first keeps the page, and only it edits the page; the other copy's receipt says `same`, with the page, the route and the id that have it (`core/articles-in.js`). Within one route the ids decide, but for a feed's article under a new id that matches one of the feed's pages by its title or words too (above). An article with no address is matched by its id alone.

## Joining it to site control

The fourth join did this (site control's read-me, "The Yomli inbox, joined", says how it came out; `mcp-server/src/inbox.js` holds the container's part). The steps it followed:

1. **The front** (`front/front.js`): before passing a request to the container, `if (isInboxPath(url.pathname)) return inboxFetch(request, env, ctx, { toRunner: toServer })`; in `scheduled`, `inboxScheduled(event, env, ctx, { toRunner: toServer })`. New secret: `INBOX_MASTER_SECRET`. A cron trigger every 5 minutes.
2. **The database**: the inbox's four tables (`queue.js`, `SCHEMA`, `TABLES`) join site control's schema and the list its database route takes (`answers.js`), so the container reaches them through the front as it reaches its own.
3. **The container's server**: `createWakeHandler({ runner, secret: INTERNAL_SECRET }).handle(request)` as one more route, and a `createRunner` with `files` = its remote bucket, `goLive` = its `GoLivePublisher` (its `preview` and `makeLive`), and `sites` = an adapter on its store: materialize a site's latest version into a folder; make a new version from the folder.
4. **Site control's tools**: connecting Yomli for a site calls `setSiteKeys`; the client's approval of a held article calls `addRelease`.

## What it costs to run

The figures below come from third-party summaries of Cloudflare's prices, read on 6 December 2026 (Cloudsteading, checked 11 November 2026; 1flare, 17 November 2026; TanStack Ship, 8 November 2026). Cloudflare's own pages were out of reach. Check them before relying on these.

Per hand-over: one Worker request and one wake; about a dozen D1 statements, five of them writes; one R2 write and one read; a job of about a second of processor time on the sample site (an import with two trial builds, then the build: 0.75 s and 0.2 s on this machine, 160 MB of memory).

| For 100 client sites, one article a week each (about 430 a month) | Cost a month |
|---|---|
| Workers Paid, which site control needs already ($5 minimum; 10 million requests included) | $0 more |
| D1 (some 2,000 rows written; 50 million included) | $0 |
| R2 (430 writes, 10 MB a year; 1 million writes and 10 GB included) | $0 |
| Container processor (some 900 vCPU-seconds; 22,500 included) | $0 |
| Container memory, if every article wakes it alone and it stays awake 30 minutes (215 hours at 1 GiB; 25 GiB-hours included, then $0.0000025 a GiB-second) | about $1.70 |
| Container disk at 2 GB awake as long (430 GB-hours; 200 included, then $0.00000007 a GB-second) | about $0.06 |

So about two dollars a month for a hundred sites at worst, on top of what site control costs. The container's size and how long it stays awake (site control's `sleepAfter`, 30 minutes) are what move it: if the runner ran in a container of its own that slept after 2 minutes, the memory would stay inside what is included.

## What a first real run must show

- That D1 counts the rows an UPDATE changed in `meta.changes` (the claim rests on it), and takes `ON CONFLICT ... DO UPDATE` and `IS ?` with a null.
- That a Worker's `request.body` can be read as a stream to a limit, and that `ctx.waitUntil` keeps the wake going after the answer.
- That the front can call its own container from `scheduled`.
- The prices above.

## What is left

- A deploy. Joined to site control (above), it runs in the tests on this machine only, as site control does.
- Joined, a job's writing-in and build run in site control's work process, with its memory and stack limits and a time limit of its own (`inbox-seconds`, 120 by default). On this machine alone (`localPrepare`, the tests here) the runner still builds in its own process, with no such limit.
- Yomli's side: nothing there sends yet. It needs the site's address, key id and secret, given by the owner; and the receipt route if Yomli wants to show what became of an article. Until then, a feed of the expert's articles brings them (above). The address of The Expert Index's own author feeds is not known here: the tests use feeds written for them (`test/fixtures/feeds`).
- A feed's article and the same article sent later through the door by Yomli have different ids, and would be two pages. Before Yomli sends, a site should take its articles one way only.
- The original-copy choice is fixed for now: the client's page names itself as the original. Pointing it at The Expert Index instead would need Yomli to send that page's address, and a setting per site.
