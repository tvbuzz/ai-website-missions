# Lead store

Keeps the enquiries of every site, each under its own site, and tells the client about each one. One small service for all sites: a Cloudflare Worker with a D1 database beside it.

**Nothing here has run on Cloudflare.** It is built and tried on one machine: in Node against a stand-in database, and in Cloudflare's own local runtime (workerd, through the `miniflare` package) with a local D1 database. No email provider is chosen, no account is used, and every person in the tests is made up. "What only a real trial settles" at the end lists what that leaves open.

## How an enquiry travels

```
visitor's browser
   │  POST /api/lead on the client's own address (JSON from the page's script, or a plain form post)
   ▼
the site's form function            core/foundation/forms/lead-handler.js, the site's Worker script
   │  checks the entry, then POST /v1/leads with this site's write token
   │  (over a service binding: no public address in between)
   ▼
the lead store                      this folder
   │  checks the entry again, keeps it under the token's site, lists what has to go out
   ▼
D1 database  ──►  mailer interface  ──►  notice to the client, download mail to the visitor
             ──►  CRM interface     ──►  the client's CRM (no CRM is built)
```

The form function is part of the core, so every built site gets it (`dist/<site>/worker/lead-handler.js`). The store is deployed once.

## The boundary

| Who | Holds | May do |
|---|---|---|
| A page, a visitor's browser | nothing | post a form to its own site |
| A site's form function | that site's **write** token, as a Worker secret | add a lead to that one site. It can read nothing |
| A client, or our tooling for one | that site's **manage** token | list, export and delete that one site's leads |
| Our own backend | the **admin** token | add and change sites, make and withdraw their tokens |

- **The site comes from the token alone.** No request names its site in a body or an address that a site's token could change. The store looks the token's hash up and reads the site from its own table. Every statement that a site's token can reach goes through one class (`src/site-leads.js`) that cannot be made without a site and binds it into every query; a test reads that file and fails on a statement that leaves the site out. Only the timer's own work crosses sites (sending what waits, deleting what is old), and no request reaches it with a site of its choosing.
- **No secret is in a page or in this repository.** A token is made by the store, shown once, and kept only as its SHA-256. The admin token is never given to the store at all: the Worker holds its hash (`ADMIN_TOKEN_SHA256`). A test builds two sites, sends enquiries, then searches every built file, every answer a browser got and every table for the tokens.
- **The store answers no browser.** No cross-origin headers, every route wants a token, and it should have no public address at all (`workers_dev: false`, no route): a site reaches it by a service binding.
- **A visitor's entry is hostile text.** It is checked twice (by the form function, and again by the store, since a leaked write token would let anyone post to the store directly), cut to size, stripped of control characters, bound into SQL as a parameter and never joined into it. Mail is plain text only, a visitor's words are never a header (name and address are refused if they hold a line break), and the notice says which lines a visitor typed: each begins with ">", the name and the address among them. An address is read as it was typed and is refused, by the form function and by the store alike, if it holds a blank, a control character, an unseen mark (zero-width, turning, the soft hyphen, selectors and tags) or a letter that shows as nothing (the braille blank, the fillers); it is not mended, since with the letters taken out it would be another address than the one typed. Letters of other scripts pass. (A lead kept before that rule may still hold such an address: its notice shows it on a marked line, and the mail interface refuses to send a mail that would be answered to it.) What the browser sent along is the visitor's too, though nobody typed it: a form can be posted with any page, campaign tag or offer key. In the notice each stands on a marked line under "Sent along by the visitor's browser", never among our own lines, and an offer is named in our words only if the site has it. Blanks in a visitor's text are drawn together to one plain space (spaces of every width, the letters that show as nothing, of those we know), and a line is folded by us at a space, at 72 letters, each part marked; a word with no space in it, such as a link, stays whole up to 200. **What that cannot do:** a screen narrower than the fold wraps a marked line once more, and the part it carries over has no mark. Plain text has no way to stop that, so the foot of the notice says it in words. The fold counts letters, not their width: a line of letters twice as wide (Chinese, Japanese or Korean writing, full-width forms) takes twice the room on the screen, and such writing has no spaces to fold at, so a mail program wraps it sooner than a line of ours. And the unseen marks are drawn into a blank only where a blank we know stands beside them; a blank that is not on our list is shown as it came. A cell of the CSV export that starts with `=`, `+`, `-` or `@` gets a leading apostrophe, so a spreadsheet shows it as text.
- **Leads are people's details.** No log line holds a name, an address or a message: a failure is logged by lead id, page and a cleaned reason. The visitor's network address never reaches the store: the form function turns it into a fingerprint keyed with the site's token. Trying addresses against a fingerprint needs that token, and the store keeps no token, only its hash.

What a leaked token costs: a **write** token lets someone add leads to that one site until it is withdrawn (the limits below still hold, and senders with no fingerprint are counted together as one). A **manage** token exposes that one site's leads. The **admin** token exposes all of them: it belongs in one place, never in a site.

## What is kept, and for how long

For each enquiry:

| Kept | Why |
|---|---|
| name, email address, message | what the visitor typed, for the client to answer |
| offers asked for | which download or callback the form was for. The store holds each key against the site's own offers: one the site does not have is kept apart (`offers_unlisted`), as the sender's word, and brings no download |
| the page's path, five campaign tags (`utm_…`), the site's host | where the enquiry came from |
| time received, time it expires | order, and deletion |
| a random visitor number, only on a site that asked for the cookie | so the client sees "returning visitor: yes" on a second enquiry. It comes from the cookie below and is never shown or exported as a number. Empty everywhere else |
| a digest of site, email address, message, offers and page (the column `fingerprint`, which is not the sender's fingerprint) | to spot the same form sent twice within two minutes. It has no key: whoever holds the row and guesses all five exactly can confirm the guess, and nothing can be read back out of it |
| the time somebody was first told of it (`announced_at`) | empty until a notice went out or the lead was marked as seen, so that an enquiry no notice reached can be found (see "An enquiry that no notice reached") |

Beside it: one row for each thing that has to go out (the notice, a download mail, a CRM hand-over) with its state, tries and the provider's reference; and, for the rate limit, one row per enquiry with the sender's keyed fingerprint and the time.

**Not kept:** the visitor's network address, their browser's name, the page they came from before, the cookie itself, and anything from a form that was refused (the trap, the timing check, a failed check, a refused flood).

| What | Deleted |
|---|---|
| A lead, and its rows of what went out | after the site's `retention_days`: 365 unless the site sets another number, from 1 to 1,095. A timer deletes them, so a lead can be read for some minutes past its date, until the timer next runs. Changing the number moves the date of the leads already kept, in one step with the change |
| Rate-limit rows | after two days |
| A withdrawn token's hash | after 30 days |
| One lead, or every lead of one email address | at once, on the client's request (`DELETE /v1/leads/{id}`, `POST /v1/leads/erase`) |
| A site with everything it has | at once, when the site leaves (`DELETE /v1/admin/sites/{id}?confirm={id}`) |

Three places hold a lead beyond this store, and deleting here does not reach them:

1. **The database's own history.** D1 keeps every database restorable to any minute of the last 30 days on the paid plan, 7 on the free one (Time Travel). It cannot be switched off. A deleted lead can so be brought back for that long, by someone with the Cloudflare account.
2. **The mail.** The notice puts the visitor's name, address and message in the client's mailbox, and the email provider keeps its own record for a time of its choosing.
3. **A CRM**, once a lead was handed over. That is the client's own system.

### The cookie

**It is off unless the site asks for it.** A cookie that recognises a visitor needs their consent in several countries, and a site as it comes should need no consent banner. A site asks with `forms.visitor_cookie: true` in its `site.json`; the build then writes `VISITOR_COOKIE: "on"` into the sketch of the deploy settings, and says that the privacy page has to state the cookie and that nothing here asks a visitor for consent. Only the word `on` switches it on. The go-live module sends no plain settings to a site's script yet, so a site published with it cannot have the cookie on until it does.

Where it is on: after a form is handed in and kept, and never before, the form function sets one cookie, `__Host-lv`: a random number and its signature, for 180 days, readable by the site's server only (`HttpOnly`, `Secure`, `SameSite=Lax`). It lets the site tell a returning visitor (`GET /api/lead` answers `{ "known": true }`) and marks a second enquiry as one. It holds nothing of the person. Where it is off, a lead that comes in carries no visitor number and is never shown as a returning visitor's. Leads kept while it was on keep their numbers: switching it off deletes none.

It is not set when the function runs on another host than the pages. On a site that had it on and no longer asks for it, a cookie that a browser still holds is not read, and is taken away with the next answer that browser gets from the form's address to a request that carried the cookie, whatever it asked there (so also where the function runs on another host than the pages, though it never set one there). Two answers do not: the script's last word when the function itself fails, a 500, and, on another host than the pages, the answer to the browser's own check before a form is sent (`OPTIONS`), which carries no cookie. The pages are static files and cannot take a cookie away, so a visitor who never comes back to a form keeps the unread cookie until its 180 days are over. A browser that sends Global Privacy Control is neither remembered nor recognised: no cookie is set, a cookie it holds from before is not read, and its next form takes that cookie away.

`DELETE /api/lead`, or a plain form post with a field `forget`, removes the cookie. **No page asks for that yet**: the built form has no "Not you?" control, so until one is added a visitor removes the cookie with the browser's own settings. The form's script also does not use the `GET` answer.

### What a privacy page would have to state

A list of facts for whoever writes the page. The wording is the owner's, and so is the legal judgement; none of this is legal advice.

- Who receives an enquiry: the business whose site it is. Who processes it for them: us, with Cloudflare (hosting and database), the email provider once one is chosen, and a CRM where the client has one.
- What is collected with a form: name, email address, message, the offer asked for, the page, campaign tags from the link that brought the visitor, where the site keeps them (on a site as it comes none before the visitor has accepted in its consent gate, and none at all on a site with no gate; unasked only on a site whose settings say that it serves only places with no consent rule; where kept, in the browser tab's own storage, in no cookie, for as long as the tab lives), and, on a site that asked for the cookie, whether the same browser enquired before.
- What is kept with it that the visitor did not type and does not see:
  - the site's address (its host) and the time the form was received, with the date on which the enquiry is deleted;
  - a scrambled mark of the sender's network, kept for two days and then deleted. It counts how many forms one sender has sent, so that a flood can be refused. The rest of this read-me calls it the sender's keyed fingerprint. The network address itself is never kept: the mark is made from it with the site's write token as the key, and the address cannot be read back from the mark without that token;
  - a mark that spots double sends: a digest of the site, the email address, the message, the offers and the page, kept with the enquiry for as long as the enquiry. It is there so that the same form sent twice within two minutes is kept once. None of the words can be read back out of it, but it has no key: someone who holds it and guesses all of them exactly could confirm the guess;
  - any other key that the form named as an offer, where the site has no such offer. It is kept as it came, as the sender's word;
  - the time at which somebody was first told of the enquiry: when a notice went out, or when it was marked as seen, by the client or by us for them;
  - how long the enquiry is: a count of the letters of its message, name, email address, page, campaign tags and offer keys, added up (the tags and the keys as they are kept, with the signs that hold a list together, so an enquiry with neither still counts six for them). It is kept in the row of each notice to the client, whether that notice still has to go out, went, was given up or was set aside, and no longer than the enquiry. From it the database works out a mark for a count above 600. Both are there so that a sending run takes on only as much text as it has time for, and long enquiries cannot hold up short ones. No word of the enquiry can be read back out of them.
  - a record of each send made for the enquiry: each notice to the client, each download mail and each hand-over to the client's CRM. It names the enquiry by our own number and holds nothing that the visitor typed. It says what the send is and where it goes (one of the client's own addresses, the offer whose download was asked for, or the CRM's name), where it stands (waiting, being sent, sent, given up or set aside), how often it was tried, when it is next due and when a sending run took it up, when it went out or was given up, the mail service's or the CRM's own number for what it sent, and, where it failed or was left out, our own words for why. A download mail goes to the address typed into the form, which the record does not hold: it is read from the enquiry. The record of sends is kept for as long as the enquiry and deleted with it: when the site's retention ends, when the enquiry is deleted or erased, or when the site leaves. The record of a notice that still waits, or was given up, goes sooner: when the enquiry is marked as seen, or when the client's address it was for is taken off the site's list. The up to 30 further days in the database's history, below, hold for it as for the enquiry.
- What it is used for: answering the enquiry, sending a download that was asked for, and telling the client. Nothing here sends marketing, and nothing records a consent to it: a client who wants to send any needs their own record of consent.
- How long: the site's retention (a year unless changed), then up to 30 further days in the database's history; the client's mailbox and CRM for as long as the client keeps them.
- The cookie, only for a site that asked for it (it is off otherwise, and then there is nothing to state): its name, what it is for, 180 days, that it is set only after a form is sent, and how to remove it. Whether it needs consent first where the visitor is (in Europe a cookie that a service does not strictly need generally does) is the owner's to settle before a site asks for it: nothing here shows a consent banner or records a consent.
- Where the data is: a D1 database can be pinned to the EU, but **only when it is created**. Decide before the first real lead.
- How to ask for a copy or for deletion, and that the client can do both themselves (export and erase, below).
- That a download mail goes to the address typed into the form, which may not be the sender's own. Each address gets at most three a day per site, and the mail holds nothing the sender typed.

## The form function (in the core)

`core/foundation/forms/lead-handler.js` is one file with no imports. It is the site's whole Worker script: it takes the form's address and hands every other request to the static files (`env.ASSETS.fetch(request)`), so an address that matches no file still gets the site's own not-found page.

At the form's address (`LEAD_PATH`, default `/api/lead`):

- `POST` takes a form, as JSON from the page's script or as a plain form post, so the form works with scripts off (it then answers with a redirect to the thank-you page). In order: the post must come from the site's own origin; an optional rate-limit binding; at most 64 KB is read (a plain form post writes one letter of many scripts as nine bytes, so a full message can come to 45 KB); a filled trap field gets an answer that looks like success and nothing is kept; a form filled in under 1.5 seconds is refused with a word to try again; each field is checked; then the lead goes to the store with the page it came from and the campaign tags. The tags come from the page's script, on a site that keeps them: a site as it comes keeps none before the visitor has accepted in its consent gate, and with no gate none at all, so its lead carries none (see "Campaign tags" in the generator's readme). Where they are kept, it is from the address the visitor arrived at, on whichever page that was: a page with no form carries a few lines that keep them in the tab's own storage until the tab is closed, for the form sent later from another page. A plain form post has no script. Only with `CAMPAIGN_FROM_ADDRESS=on` are its tags read from the address of the page it was sent from, when that page is the site's own and still carries them; without that setting the function leaves the address unread. The store gets eight seconds to answer. If it cannot be reached it is tried once more with the same id, and if that fails the visitor is told to write instead: a lead is never dropped quietly. If the store finds the entry at fault (422) it is not tried again, and the visitor is asked to check their details. A refusal from the store's limits reaches the visitor as "try again later" with `retry-after`, in words that say whether it was this sender or the whole site.
- `GET` says whether this browser handed in a form before. `DELETE` forgets it.

What a site's Worker needs, none of it in a page or in the repository:

| Name | Kind | What |
|---|---|---|
| `LEAD_STORE` | service binding | the lead store. Or `LEAD_STORE_URL`, an address, where no binding can be had |
| `LEAD_STORE_TOKEN` | secret | this site's write token. It also keys the cookie and the sender's fingerprint, so replacing it forgets returning visitors and starts the sender counts anew |
| `LEAD_LIMITER` | rate-limit binding, optional | a first fence against bursts. If it fails, the form goes on: the store's limit is the one that counts |
| `LEAD_PATH`, `THANKS_PATH` | plain settings | written by the build |
| `ALLOWED_ORIGIN` | plain setting, optional | see the file's head |
| `VISITOR_COOKIE` | plain setting, optional | `on` for the cookie that recognises a returning visitor. Off without it. The build writes it for a site whose settings ask for the cookie |
| `CAMPAIGN_FROM_ADDRESS` | plain setting, optional | `on` to read campaign tags from the address of the page a form was sent from, when the form itself carries none. Off without it. The build writes it only for a site whose settings say that it serves only places with no consent rule |

Without a store or a token the form answers "we could not take your details just now, please write to us directly" (503) and logs why.

## The store's addresses

All under `/v1`, all with `Authorization: Bearer <token>`, all JSON.

| With | Address | Does |
|---|---|---|
| write | `POST /v1/leads` | keeps a lead. An offer key the site does not have does not turn the lead away: it is set apart from the site's own. That holds for a key of the shape of a key (small letters, digits and hyphens, up to sixty) and up to ten of them; a form with anything else as an offer is refused whole, as before, by the form function and by the store (422, "Unknown offer."). 201 with its id; 200 `duplicate` for the same id, or the same words, offers and page from the same address within two minutes; 422 with the fields at fault; 429 with `retry-after` and `scope` (`sender` or `site`) |
| manage | `GET /v1/site` | the site's settings, its number of leads, and how many of them nobody has been told of (`unannounced`) |
| manage | `GET /v1/leads/unannounced?limit=` | the leads nobody has been told of, the longest wait first, each with `why` (`no_address`, `failed` or `late`), and their `count` |
| manage | `POST /v1/leads/seen` `{ "ids": ["…"] }` | marks up to 500 named leads as seen: they leave that list, and a notice that still waits for one of them, or was given up, is taken out, so that nobody is mailed later about an enquiry they have read. That holds for every address of the site, also where another address already got its notice. The answer says both: `marked`, the leads newly marked, and `notices_withdrawn`, the mails that will not go now. A notice that is being handed to the provider in that very moment is not counted among them: it may still go out; if it does not, it is not tried again |
| manage | `GET /v1/leads?limit=&before=` | newest first, at most 500 a page, with a cursor |
| manage | `GET /v1/leads/export?format=csv\|json` | every lead of the site, written out page by page |
| manage | `GET /v1/leads/{id}`, `DELETE /v1/leads/{id}` | one lead |
| manage | `POST /v1/leads/erase` `{ "email": "…" }` | deletes every lead of that address |
| admin | `PUT`, `GET`, `DELETE /v1/admin/sites/{id}` | a site's settings: `name`, `origin`, `notify_to` (up to five addresses; notices that still wait follow a change, see "Email"), `offers` (a title and, where the offer has one, a `download_url`), `retention_days`, `limits`, `crm` |
| admin | `GET`, `POST /v1/admin/sites/{id}/tokens`, `DELETE …/tokens/{id}` | list, make (`{ "scope": "write" \| "manage" }`, shown once) and withdraw tokens |
| admin | `…/sites/{id}/leads…` | the same as the manage addresses, for our tooling |
| admin | `GET /v1/admin/health`, `POST /v1/admin/maintain`, `GET /v1/admin/sites` | counts and what is waiting; run the timer's work now |
| admin | `GET /v1/admin/unannounced` | which sites have leads nobody has been told of: for each its count and the oldest one's time, and the total. Nothing of a person |
| admin | `POST /v1/admin/retry-failed`, or `…?site={id}` | puts what was given up back in line, after a provider was down for longer than the tries last |

The admin token is refused at a site's addresses, and a site's token at the admin's.

### Limits

Counted in the database, in one statement with the insert, so two forms that arrive together cannot both slip under a limit. Each can be set per site.

| Limit | Default |
|---|---|
| one sender, ten minutes | 5 |
| one sender, a day | 20 |
| one site, an hour | 200 |
| download mails to one address, a day | 3 |

A sender is the keyed fingerprint of an IPv4 address or of an IPv6 network of the usual home size (the first 64 bits). A repeat of the same lead does not count. A refusal says how long to wait: the longest wait among the limits that are full.

What these limits do not do:

- **They bound a flood; they do not stop a patient sender.** Someone who changes networks, or holds a larger IPv6 block than a home has, is a new sender each time. The site's limit for the hour is what holds then, and it holds for everyone: while it is full, real visitors are told to try later too. No challenge such as Turnstile is built.
- **With no network address there is one sender.** The fingerprint is made from `cf-connecting-ip`, which Cloudflare sets. On a host that does not set it, every visitor counts as the same sender, and the sixth form in ten minutes is refused whoever sent it.
- **A refused form still costs the database two statements.** The optional rate-limit binding (`LEAD_LIMITER`) stops a burst before the store is asked at all; a site on the free plan should have it.
- **The limit on download mails counts exact addresses.** `name+1@…` and `name+2@…` are two addresses, and two forms that arrive in the same instant can each be counted as the third.
- **The double-press check is not exact.** Two identical forms that arrive in the same instant are both kept; a moment apart, the second is answered as a duplicate.

## Email

Sending goes through one interface, `mailer.send(message)` in `src/mail.js`, and nothing else in the store knows how mail leaves. `message` is `{ from, fromName, to, replyTo, subject, text, key }`; it answers `{ id }` or throws a `MailError` that says whether trying again may help.

- `memoryMailer()` is the stand-in that the tests read. `standInMailer(binding)` is the same stand-in reached from inside the local runtime.
- **No provider is built, and none is chosen.** A deployed store has no mailer until an adapter is added in `mailerFromEnv` (about twenty lines: one HTTPS call, the provider's token read from a Worker secret, the provider's faults mapped to temporary or not). Until then every notice waits in the database and is looked at again every fifteen minutes without using up a try, so nothing is lost between going live and choosing. The same holds while `MAIL_FROM` is missing or is not one plain address.
- A lead and the list of what has to go out for it are written in one step. Sending happens afterwards from that list: right after the lead is kept, and again on the timer. A provider that is down delays a notice; it never makes the visitor's form fail. A send is tried seven times: at once, then after 1, 5 and 30 minutes, 2, 6 and 24 hours. After that it is marked failed and logged, the lead itself stays in the store and in the export, and `POST /v1/admin/retry-failed` puts it back in line.
- **A mail goes out at least once, not exactly once.** If the database cannot record a send even at a second try, or a run is cut off between sending and recording, the mail is sent again later. Each message carries a `key` that stays the same across tries, for a provider that can refuse a second copy.
- The timer sends at most forty things a run. That keeps one run under what the free plan allows it: fifty calls out, and fifty questions to the database (a batch counts as one; a run asks six, and one more for each thing it sends, which a test holds it to. A database that stumbles is asked a second time for each write that failed, so a bad run can ask more).
- **The time to build a notice grows with the length of the visitor's text, and no faster, whatever the text holds.** Every pattern that reads a visitor's text either cannot fail once it has begun, or may begin in one place only (the first letter of its run or of its line), and the folding looks for a space only within the part it is cutting. Before that, one pattern read a text of unseen marks again from every letter: 5,000 of them took about 70 ms here, more than a whole run has. `test/notice-speed.test.js` holds it with the worst texts we could make, forty-two kinds and several hundred mixed ones, each at the full 5,000 letters a form may bring: one notice may take 1 ms, a tenth of the 10 ms of processor time the free plan gives a run; eight times the letters may not take more than a clock's error over eight times as long; and every text is shown letter for letter as before the mend. Measured here, on this machine and in Node, for 5,000 letters: 0.02 to 0.04 ms for ordinary words, about 0.1 ms for unseen marks, 0.15 to 0.4 ms for the slowest kinds (a mark or a blank on each of 2,500 lines), and half a millisecond to two for the very first notice a new process builds. **What that alone did not settle:** a run sends up to forty things. Forty notices in a process that had built none took 3 ms for ordinary words of that length and 11 to 14 ms for forty of the slowest texts, which is more than the free plan's 10 ms (the same forty took 17 to 37 ms before, and three seconds for the unseen marks). A run that is cut off has its mails released after half an hour and tried again, and each cut-off run costs every mail it had in hand one of its seven tries, real notices among them. So a run is also bound by the size of what it builds: the next point.
- **A timed run takes on only as much of visitors' text as it has time to build.** A Worker cannot time itself (its clock stands still while it computes), so a run counts letters, before it takes anything on. Each notice's row holds how many letters it is built from (`letters`): the lengths of its lead's message, name, address, page, campaign tags and offer keys, as the database counts them, and no word of a lead. The count is written with the row, by the statement that puts the notice in line, from the lead as it is kept. There are three such statements: with the lead itself, when a site's addresses change, and when a run moves a notice to the addresses of now. A lead's text never changes once it is kept, so the count stays true. The table has no default for it and checks it: a row put in line without a count is refused, and so are a notice with none and a count on a download or a hand-over. A run then claims notices only while their letters together stay within `RUN_LETTERS`, 24,000.
  - **A notice that does not fit is passed over and not written to at all.** No try is used, its next time and its place in the line stay, and it costs the run no question to the database. To everything else in the store it is a notice that no run has looked at: marking its lead as seen takes it out of the line, a change of the site's addresses moves it, deleting its lead deletes it.
  - **The first notice a run comes to always goes, however long,** so every run makes headway and a notice at the head of the line never waits for good. A download mail and a hand-over to a CRM are never held back: they build no notice. (A hand-over is given the whole lead, though. No adapter exists yet; one that builds much from the text will have to be counted too.)
  - **Ordinary enquiries are not kept waiting by long ones, nor one site's by another's, however many long ones wait.** The table marks a notice of more than 600 letters as long (`long`, which the database works out from the count; 600 is an even share of the 24,000 for each of the forty places), and the line of what is due is kept by that mark: the rows of ordinary length and those that build no notice in one list, the long notices in another, each in the order of its next time. A timed run reads the head of both, up to two hundred rows of each, in one question to the database, and takes at most forty things. After the first notice of the line it takes those of ordinary length first, in the order of the line. The longer ones get the room that is left, in their order. So behind three hundred of the longest hostile leads, thirty-nine of forty short enquiries go with the next run and the fortieth with the one after, since the long notice at the head of the line takes one of a run's forty places; of forty enquiries of a paragraph each, some thirty go at once and the rest five minutes later. Taking the line in its order would leave room for six. Before each row held its size, a run read the first two hundred rows of one line, and two hundred long notices hid every enquiry behind them. The mark stands in the table at 600 letters and does not follow `RUN_LETTERS`. With a larger bound more long notices fit a run, ordinary still means up to 600, and those still go first: a run that ordinary rows fill takes one long notice, the head of the line, whatever room the bound has. With a bound below the size of the long notice at the head (some 7,000 letters for the longest leads), that one notice uses the whole bound and no enquiry goes with it: the run reads the enquiries and has no room for them.
  - The run's answer counts what it looked at and passed over among `waiting`, and one log line says how many there were, in counts alone.
  - **The pass right after a lead is kept is not bound.** It sends one lead's mail, at most five notices of one text, and that cost a run no more here than forty ordinary enquiries cost the timer (see the figures below). Were it bound, a long lead for a site with several addresses would leave notices for the timer while the provider works, and a stranger could build a line of them.
  - A plain setting `RUN_LETTERS`, a whole number, gives another bound, for a plan with more processor time. A value that is no whole number from 1 leaves the store's own, and each run says so in the log. A small number is taken as it is: a run then sends few notices. Two runs at the same moment each have their own bound, as each has its own time.

  **In practice:** forty notices of up to 600 letters each, all told, go in one run. So do three notices of the longest leads a form can bring (5,000 letters of message and some 1,900 around it, a few hundred more where the tags are full of quotes): with the timer every five minutes that is thirty-six such notices an hour, when nothing shorter wants the room. A lead for a site with several addresses has one notice for each. After a provider was down, forty honest enquiries of a thousand letters each take two runs: some twenty-three go at once and the rest five minutes later, with no try used.

  **How 24,000 was chosen.** From whole runs, measured here, on this machine and in Node, each in a process that had sent nothing before, on the stand-in database, counting the run's own script and not the database's time. Each figure is the middle of nine or twenty-one such runs. Single runs lay up to half as much again above the middle, and three of some nine hundred took over 20 ms where the others like them took 6 to 10: the machine, not the text. Forty ordinary enquiries of 100 letters took about 5 ms, of 350 to 550 letters all told 5 to 6; a run that sent one short notice took 2 to 2.5. With no bound, forty of the longest hostile leads took 16 to 30 ms. With the bound, the worst lines we could make took 6 to 7 ms (forty hostile notices that fit the bound together; the forty longest with sixty short ones behind them, hostile or not, of which one long and thirty-nine short went), and the forty longest alone, of which three went, about 4. Measured again when each row came to hold its size, the code before and after side by side, the middle of nine runs each: forty short enquiries took 4.6 ms before and 4.7 after; three hundred of the longest with forty short enquiries behind them 4.5 before, when three long ones went and no enquiry, and 4.7 after, when one long one and thirty-nine enquiries went; with a thousand and with five thousand long ones ahead, 5.6 and 4.7. So reading two lists costs a run nothing that shows, and a flood does not either. A lower bound made the worst run no quicker that we could measure (6 to 6.6 ms at 8,000), since forty notices of any kind cost about that much; a higher one cost about 0.07 ms for each further 1,000 letters: 7.5 to 8.5 ms at 40,000, 10 to 11 at 80,000. So 24,000 is about the most of a stranger's text that can be let in before it shows in a run's time. The pass right after a lead took 2 to 3 ms for an ordinary enquiry to one or to five addresses, and 5 to 5.5 for the longest hostile lead to five. `test/run-bound.test.js` holds what a run takes and leaves; it measures no time.

  **What this does not settle:**
  - **Whether a run fits Cloudflare's 10 ms at all.** The bound takes out what a stranger's text could add. What is left is what forty ordinary notices cost: about 5 ms of the run's own script here, before whatever Cloudflare's database and a mailer cost a Worker, on a processor that may be slower than this one. Only a trial on Cloudflare says whether forty things a run are too many on the free plan; the paid plan's limit is far higher, and there the bound could be lifted with the setting.
  - **Long notices still wait behind long ones.** A line of long hostile text no longer hides ordinary enquiries, however long the line. What it still delays is other long notices: they go in their order, at most three of the longest a run (thirty-six an hour), and one a run while ordinary enquiries take the rest of the room, so such a line takes hours to clear. Among them a run sees the first two hundred: a shorter long one that would fit beside the head waits its turn behind two hundred longer ones. Two hundred rows are two hundred of the longest leads for a site with one address, or forty for a site with five.
  - **The long notice at the head of the line takes one place in each run.** While a long notice is the first notice of the line, each run sends it before anything else, with its some 7,000 letters of the run's 24,000 (a few hundred more where the tags are full of quotes). That is what keeps a long honest enquiry from waiting for ever. It costs the ordinary ones one of the forty places and that room, run after run, for as long as a long notice stands at the head.
  - **A flood of short enquiries still delays what is behind it.** The ordinary rows are one line for all sites, forty a run, and a run reads its first two hundred. A stranger who fills it with short enquiries while mail does not go delays every site's enquiries behind them, by one run for each forty. A site takes at most two hundred leads an hour as it comes, and one sender twenty a day. A turn for each site in the line would end that, and is not built.
  - Either line builds only while the provider is down or failing: while mail goes, a lead's notices leave with the lead and never wait for the timer.
  - **An honest long message waits with the hostile ones.** The store cannot tell them apart; a 5,000-letter enquiry behind a line of long ones goes when its turn comes.
  - **What the database reads for the list.** No lead: the two lists are read from the rows of what has to go out alone, each by the one index (`deliveries_due_by_size`: state, mark, next time), up to two hundred rows of each however many wait, with nothing sorted. Before, each timed run had the database read up to two hundred leads, text and all, to count them. The leads of what a run takes on are read as before, at most forty. Cloudflare's page on D1's generated columns says that D1 has columns the database works out, of the kind used here too, and that an index can be defined on one (read on 5 December 2026); here they ran in Cloudflare's local runtime alone, never on D1 itself.
  - **A download or a hand-over is fetched with its lead.** A run reads the whole lead for every row it takes, also where it builds nothing from the text: forty such rows for the longest leads bring some 270,000 letters into a run that counts none of them. What reading them costs a Worker is not known from here, where the stand-in hands them over at no cost.
  - The count is of whole characters. A text of letters that a script holds as two halves (many emoji) costs about as much a counted letter as the slowest texts; the measurements include it.
- The notice's reply-to is the address the visitor typed. A client's automatic reply (an out-of-office note) will go to that address.
- The notice names an offer in our words ("Asked for:") only if the site has it, by the site's own title. The page, the campaign tags and any other offer key came from the visitor's browser and stand on lines marked ">", like the message.
- **A notice that has not gone out follows the site's addresses.** A lead's notices are put in line for the addresses the site has at the moment the lead is written, read in that same step. When a site's `notify_to` changes, the notices that still wait follow, in one step with the change: every lead whose `announced_at` is empty (with no hour of grace here), and every lead with a notice still waiting for an address that is no longer the site's, is put in line for each address of now; what waited for a replaced address, or was given up there, is taken out. So `retry-failed` cannot bring an old address back. A notice that slipped past the change is not sent when its turn comes if its address is not among the site's, and waits for the addresses of now; unless its lead was marked as seen in that same moment, in which case nothing is put in line for it and the run counts it as dropped. What this does not do:
  - **A run that is at work when the change lands finishes with the addresses it began with.** A run reads each site once, when it begins, and then sends what it has claimed, at most forty mails; a read before each mail would not fit the fifty questions a run may ask. So for the length of one run, a few seconds to a few minutes, mail can still go to the address that was just replaced. A lead nobody had been told of is then mailed to the new address as well;
  - a notice that already went out is not sent again to the new address. That also holds where the old address was wrong but took the mail (a mistyped address at a domain that accepts everything, a mailbox nobody reads): the store counts such a lead as told, it is on no list, and nothing here sends it again. The export has every lead, and that is the way to get them to the client;
  - a site that gets its first address, or a new one after its notices failed, is sent every enquiry of its own that nobody was told of, however old, forty a run, or fewer where their text is more than a run takes on (see Email). Leads that were marked as seen are left out.
- The notice goes to the client's addresses with the visitor's address as reply-to. The download mail goes to the visitor, for an offer whose settings hold a `download_url`, and holds nothing that the sender typed.
- `MAIL_FROM` is the address mail is sent from. Each provider wants that address's domain verified with DNS records first.

### An enquiry that no notice reached

A lead can be kept while nobody is told of it: the site has no address for notices, the provider refused the notice for good, every try failed, or, as today, there is no provider at all and the notice waits. The store has no second way to send a warning, so it does the simplest thing that needs none. Each lead holds the time somebody was first told of it (`announced_at`), and the leads where that is empty can be counted and listed.

- A lead is **unannounced**, and on the list, when no notice for it has gone out, nobody has marked it as seen, and its notice is not still on its way: a notice is given an hour before its lead counts, and the first four tries fall within that hour. "Went out" means that the mail provider took the mail; whether anyone reads the mailbox, the store cannot know. That a notice went out is written on the lead in one step with the notice's own row.
- **The client's side** (manage token): `GET /v1/site` carries the count, `GET /v1/leads/unannounced` the leads themselves with the reason for each, at most 500 at a time and the longest wait first (there is no second page: the rest shows as the first are marked), and `POST /v1/leads/seen` takes the named leads off the list once someone has read them. **Nothing in this repository shows a client that count yet.** Whatever a client is given to look after their site (a page of their own, a dashboard) has to show it each time they open it, or the count is read by nobody but us.
- **Our side** (admin token): `GET /v1/admin/unannounced` names the sites with their counts, `GET /v1/admin/health` has the total, and the timer writes one log line at each run while the total is not zero ("3 enquiries have reached nobody yet: …"). A lead that comes in for a site with no address is logged at once. None of these holds a name, an address or a message.
- **It is a list to look at, not a message that arrives.** Until a provider is chosen, somebody or something has to look: the client, once they are given a place that shows it, and we by a daily read of the overview or an alert on the log line. With no provider, every lead is on the list an hour after it came in. A site that takes its leads through a CRM alone, with no address for notices, stays on the list for good unless its leads are marked as seen.
- A lead leaves the list when its notice goes out after all (`retry-failed`, a new address for the site, a provider that is back), when it is marked as seen, or when it is deleted.

## CRM

`src/crm.js` holds the interface: an adapter is `{ name, forward({ lead, site, settings, env, fetch }) → { reference } }`. A site names its adapter in its settings; the store hands each kept lead over once and tries again on a temporary fault, the same way as for mail. **No CRM is built**: `src/worker.js` registers none, and a site that names an unknown adapter has the hand-over marked skipped, with the reason. A site's settings may hold no key or password (the store refuses settings that look like one): an adapter reads its secret from the Worker's secret store.

## Run the tests

Needs Node 22.13 or newer (for `node:sqlite`).

```
cd lead-store && npm test         # 123 tests in Node, against test/d1-standin.js
```

From the repository's root, `npm test` runs these too, and with them `test/lead-capture.test.js`: a built sample site, a second site and the store in Cloudflare's local runtime with a local D1 database, plus one pass in a real browser. The runtime is not a dependency. Install it for a run:

```
npm install --no-save miniflare@4     # tried with 4.20260730.0
npm test
```

Without it those tests fail by name rather than pass untried; `SKIP_RUNTIME_TESTS=1` leaves them out on purpose and lists them as skipped.

`test/d1-standin.js` is written from Cloudflare's pages on the D1 binding (prepare, bind, run, all, first, raw, batch as one transaction, no `BEGIN`, a wrong number of values refused). The end-to-end test runs the same statements against the runtime's D1 and against the stand-in and compares the answers. The stand-in can also be told to fail a statement, which is how the tests reach what happens when the database stumbles, and it counts how often it is asked.

`test/review-findings.test.js` holds what two independent reads of the code found, each with the test that would have caught it. `test/second-review.test.js` holds what a later review of lead capture as a whole asked to be mended (enquiries no notice reached, what the visitor's browser sends along, the list for a privacy page, a changed address), each with the test that fails when the mend is taken out, and what a further read of those mends found. `test/notice-speed.test.js` and `test/seen-and-moved.test.js` hold what the review of those follow-ups found: the time a notice takes for the worst texts a form can bring, the address on a marked line, and what the run does with a notice whose lead is marked as seen while the run has it in hand. The first of the two measures time, with bounds several times above what it measured here; on a machine that is very busy it is the one test that could fail for no fault of the code. `test/run-bound.test.js` holds the bound on what one timed run builds: what a run takes and what it leaves as it was, for forty of the longest hostile leads, for forty ordinary enquiries, and for ordinary enquiries behind long ones, three hundred of them too; that each notice's size is right on its row at every place a notice is put in line, and that the table refuses a row without one; that the two lists are read by the index and no lead is read to make them; that a notice a run passed over is marked as seen, moved or deleted like any other; and that the pass right after a lead is kept sends all of that lead's notices.

## Deploying, one day

`wrangler.example.jsonc` is a sketch of the store's settings, written from Cloudflare's pages and never tried. In order: create the D1 database (in the EU jurisdiction if that is wanted), apply `migrations/0001_init.sql`, set the secret `ADMIN_TOKEN_SHA256`, deploy with no public address, add each site (`PUT /v1/admin/sites/{id}`), make its write token, and give the site's Worker that token as a secret and the store as a service binding.

That one migration file has been changed in place, since no database has been made from it outside the tests. A database made from an earlier copy is not brought along: make it anew from the file as it is now. The copy before this one lacks, in the table of what has to go out, the count of a notice's letters (`letters`), the mark the database works out from it (`long`) and the index by that mark (`deliveries_due_by_size`, in place of `deliveries_due`). On such a database the store does not work: the statement that keeps a lead puts its notices in line in the same step and names the count, so every form would be refused and no enquiry kept, and the timer's list and the overview would fail too. Nothing warns of that beforehand where the file was applied with Cloudflare's migrations command, which keeps a record of the files it has applied and, as far as we know, does not run a changed one again. Run by hand against such a database, the file stops at the index with `no such column: long`. A still earlier copy also lacks two columns and an index of the leads' table, and every count of unannounced leads would fail on it. Once a database exists that holds leads, a change to the tables is a new numbered file. For this change that file would build the table of what has to go out anew and give every notice its count from its lead: a column that may not be empty and has no default cannot simply be added.

One thing stands in the way today, and one step is by hand:

- **No mailer.** See "Email".
- **The site's token is set at Cloudflare by hand, once, after the site's first publish.** The go-live module names the service binding in every version it uploads, and has Cloudflare carry the secret over from the version before (a binding of type `inherit`), so a release does not lose it. It never takes the token itself. Until the token is set, the form tells each visitor to write directly, and the go-live module does not make the site live unless told to. Its read-me has the steps, under "The lead store".

## What only a real trial on Cloudflare settles

- Whether the settings files are right: the store's, and the site's with its service binding, secret and rate-limit binding. None was tried.
- That a site's script, as uploaded by the go-live module, starts. The local runtime refused an entry file that exported a string, which is why the two names moved to `names.js`; the real upload may check more.
- Routing on the real network. Locally, with the form's address listed to run the script first, an address that matches no file gets the not-found page straight from the files, with the site's headers, and never reaches the script; with nothing listed it reaches the script, which hands it back. Both end at the same page. The local tool serves one site's files per instance, so the second site ran as its script alone.
- The cookie in real browsers on a real https address, and what a consent tool does around it.
- The sender's address: the function reads `cf-connecting-ip`, which Cloudflare sets. Locally the test sets it.
- D1 under load: how long a write takes from where the visitors are, and the free plan's limits (100,000 rows written a day; by my count of the statements a lead with one notice writes about eighteen, indexes included; how D1 itself counts them is not known from here).
- The timer (a cron trigger, every five minutes in the sketch), the time a Worker may run after it has answered, and the free plan's 10 milliseconds of processor time, 50 outside calls and 50 questions to the database for each run. The store is written to stay under the last two and a test counts them on the stand-in, but the local runtime enforces none of the three. For the first, whole runs were measured here, in Node on the stand-in database, and not on a Worker: a run's own script took 2 to 2.5 ms to send one short notice, about 5 ms for forty ordinary enquiries, and 6 to 7 ms for the worst line of hostile text we could make, now that a timed run is bound by the letters it builds from (see Email). Forty things are half of the 10 ms and more, before anything that Cloudflare's own database and a mailer cost a Worker, on a processor that may be slower or faster than this one. So whether forty things a run fit the free plan is not known from here, and nor is how Cloudflare counts a run's processor time.
- Mail: delivery, the sending domain's DNS records, the provider's limits and faults, and whether a notice lands in the client's inbox or in spam.
- The service binding's cost and limits between two Workers of one account.
