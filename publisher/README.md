# Publisher

Puts a built static site on Cloudflare with no person in the loop: a folder of files goes up as a new version, can be looked at on an address of its own, is made live, and can be taken back to an earlier version, byte for byte.

A site is one Cloudflare Worker with static files. The lead-form function travels with it as the Worker's script. For a site that keeps its enquiries in the lead store, each version that is no draft also names the link to the store, and Cloudflare carries the store's token from one version to the next: [The lead store](#the-lead-store). One command, `store-token`, sets that token for a new site with no person: [The store's token without a person](#the-stores-token-without-a-person).

**A draft is never made live.** A build that the generator marked as a draft is refused by `publish` and by the dry run, and a draft that went up to be looked at is refused by `live` and `back`: [A draft is never made live](#a-draft-is-never-made-live). And a draft never reaches the real lead store: [A draft and the lead store](#a-draft-and-the-lead-store).

**Nothing here has touched Cloudflare.** The module was written from Cloudflare's documentation as it stood on 4 December 2026 and is tested against a local fake written from the same pages. The two calls of `store-token` are the exception: no page was read for them, and they and the fake's side of them were written on 5 December from the code of Cloudflare's own tool and the types of its SDK. The section [What only a real run can show](#what-only-a-real-run-can-show) lists what that leaves open.

A separate review of the first commit found that the publisher took over any Worker of the settings' name. That is mended; [After the review](#after-the-review) says what changed and what stays.

It does not attach a domain to a site. That is a later module; see [Not in this module](#not-in-this-module).

## Try it

Node 22 or later. The module has no dependencies, so there is nothing to install for it. One of its seventeen test files joins it to the generator and the lead store, and needs the repository's own libraries (`npm install` at the top of the repository); without them that one test fails and says so.

```
cd publisher
npm test          # 228 tests against the local fake; no network beyond this machine, no key
npm run dry-run   # prints every call a publish of sample/site would make; no network, no key
```

## The four actions

| Action | What it does | Calls to Cloudflare |
|---|---|---|
| **publish** a folder | Copies the build into our own record, then sends it up as a new numbered version. Nothing is live yet. A build that is a draft is refused, unless it is asked for as a preview. | A look at the Worker, the file list, the files Cloudflare lacks, one new version. Before a site's first version, the Worker is created with nothing live, if none of that name is there. |
| **preview** version n | Gives the address where that version can be seen before it is live. | None: the address came back with the version. |
| **make live** version n | Sends all traffic to that version. Never to a draft. For a site with a lead store, not to a version whose form has no token for the store, unless it is told to: [Going live and going back without a token](#going-live-and-going-back-without-a-token). | A look at the Worker, a look at the version, one switch. For a version that still waits for the lead store's token, before the switch: the Worker once more, the lead store, the file list, and one new copy of the version if Cloudflare has a token to carry. |
| **take back** | Sends all traffic to the version that was live before, or to one you name. Never to a draft. To a version that was live before it needs no word, and no failure on the way to a token stops it; to one that was never live it stops where `live` would. | The same, after a look at what is live now. If Cloudflare no longer has the old version, or refuses it, our own copy goes up again first. |

Also: **list** the versions, **status** (compares our record with what Cloudflare says is live; it changes nothing at Cloudflare), **verify** (fetches every file of a version from an address and compares the bytes with our copy), **export** (writes a version back to a folder from our copy). And, for a site with a lead store, **store-token**: it sets the site's token for the store at Cloudflare, with no person, and makes nothing live ([The store's token without a person](#the-stores-token-without-a-person)).

A publish of a build that is the same as the latest version sends nothing. "The same" means the same files, rule files, script, script paths and settings: one hash, the digest, covers them all, and "byte for byte the earlier one" is that digest being equal.

Take back with no number undoes the last switch. Two in a row end where they began.

### Which Worker a site may touch

The key a real run needs may be able to change every Worker on the account. So the publisher itself is a fence between one site and all the others. It cannot tell whose a Worker is; it refuses to guess.

- **A site's record names its Worker**: the name, the account, and the id Cloudflare gave it. The publisher works on that Worker and no other. The record also names its site: copied into another site's folder, it is refused.
- **Settings that name another Worker or another account than the record are refused** before any call, by every command, the dry run and the commands that only read the record included. A record is not moved to another Worker.
- **Before a site's first version**, the publisher looks whether a Worker of the settings' name is on the account. If none is, it creates one, with nothing live. If one is, it stops with a plain message and changes nothing: this site's record did not create it. That holds for a second site with the same name, and for a site whose record folder was lost.
- **The one way past that stop** is the settings saying `"adoptWorker": true`, in so many words. Then the Worker is taken up as the site's own. An address the settings ask for is switched on; nothing is ever switched off, and if Cloudflare's answer does not say as a plain true or false how an address stands, the run stops instead of guessing. Nothing is live until `live` is run. Told to adopt a Worker that is not there, the publisher creates nothing.
- **Every later run first looks at the Worker again** and compares its id with the record. A Worker that was deleted and made again under the same name is another Worker: the publisher leaves it alone. So does a Worker that is gone: it is not made a second time.
- **No id is no proof.** If Cloudflare's answer for a Worker carries no id, or the record holds none, the publisher stops instead of taking the name for enough.
- **`adoptWorker` is a word for one use.** It names no Worker, only the wish to take up whichever has the settings' name. Once the record holds the Worker the word does nothing, and every run that looks at the Worker says to take it out: a `publish` that sends a build, `live` and `back`. A `publish` of an unchanged build ends before that look, and says nothing. Left in, it would take up a Worker of that name again if the record were ever lost.

What the fence rests on, and where it ends:

- **On the id.** That Cloudflare's answer for a Worker always carries one, and that a Worker made again under an old name gets a new one, is on no page that was read. If the id is missing the publisher stops. If Cloudflare gave a Worker made anew the old id, the fence would not notice. The first trial tries it: step 9 of [A first real run](#a-first-real-run).
- **On the moment of the look.** The Worker is looked at when a run begins, and the calls after it go by name: Cloudflare's calls for the file list, the addresses and the switch take nothing else. A Worker swapped in the seconds between the look and a call would get that call. Where a run meets an answer that another Worker of the same name would give as well, the publisher looks again. "No such version" and a refused switch are such answers: a site's own Worker gives them for a version that Cloudflare deleted, and a stranger's for a version it never had. So before our copy of a version is sent again, for either reason, the Worker's id is compared with the record, and once more after the copy went, before the switch. A Worker swapped during `live` or `back` gets no copy of the site because of what it answered, and nothing is made live on it after a re-send. What is left: a Worker swapped in the moment between that look and the copy's first call gets the copy, as a version that is not live. The look after the copy sees it: nothing is made live, the record does not count that copy as this site's, and the error says where it went. And a switch sent in the very seconds after a look is made.

If the answer to "create the Worker" is lost on the way back, the next run finds a Worker of that name which the record cannot show to be its own. It stops, and says that an earlier run asked for one at such a time. Look at the Worker in the dashboard; if it is new and empty, say `"adoptWorker": true`. The publisher does not take it up by itself: that would be the guess this fence is there to refuse.

### A switch that was cut off

A switch is noted in the record before Cloudflare is asked for it. If the run dies after that, nobody knows whether Cloudflare made the switch, and the note is still there. The next `live`, `back` or `status`, and the next `publish` that sends something, reads what is live and settles it: made (the record follows, and the history marks the entry as recovered), or not made (the note goes). The same command run again after a cut ends where it was meant to: a `live` that was made is not made twice, and a `back` that was made is not undone by a second `back`. That holds also when `status` or a publish came in between and settled the record. A `publish` of an unchanged build asks Cloudflare nothing and settles nothing; until then `list` and that publish show `unsettledSwitchTo` beside each version, since what the record has as live may not be what visitors get.

A `back` that was cut off and found made is answered "done" once: to the same command run again after the error, or to `live n` or `back --to n` naming the version it went back to, with exit 0 and nothing switched. As long as that `back` is the last switch in the history, a `back` with no number after that is refused, with exit 1 and nothing switched: "done" a second time could be read as "went back once more", and going on to "the version before" would undo the going back. To go on from there, name the version, with `live` or `back --to`.

`back` with no number always reads what is live first. If Cloudflare serves another version than the record has as live, "the version before" is not known: it stops and asks for the version by number. `back --to n`, where the record has version n as live, reads what is live too: it says "the live one already" only if Cloudflare serves that version, and otherwise makes it live, as the command asks.

### Our own record

Cloudflare keeps versions too, but deletes old ones, so the way back does not rest on it. (One case does: with the lead store gone from the account, no copy of a version that names it can go up again, so the way back to such a version needs the copy that Cloudflare still holds.) Before anything is sent, a build is copied into a folder that is ours:

```
<state>/<site>/record.json            the Worker, the versions, which one is live, the history of switches;
                                      for a site whose token "store-token" set: the token's id at the store, never the token
<state>/<site>/builds/<n>/files.json  the file list of build n: path, size, type, hashes
<state>/<site>/builds/<n>/worker.js   the script that went up with it
<state>/<site>/blobs/<sha256>         each file's bytes, stored once
```

Every upload reads from that copy, and each file is checked against its hash as it is read. A damaged copy never becomes a version, and it stops the run, with one exception: on the way back to a version that Cloudflare still holds, where our copy would go up again only to ask for the token, the log says that the question could not be put and the site goes back to Cloudflare's copy. The folder holds no key and no token. It does hold the site's files, so keep it where it survives: if it is lost, so is the way back to a version Cloudflare has deleted.

One run at a time writes a site's record; a second is refused while the first holds the lock. The lock is a folder with a note of who holds it. If a run is killed, the lock stays, and the refusal then says which process held it, since when, whether that process is still running on this machine, and how to clear it: remove the lock folder it names, then run `status` before anything else.

## A draft is never made live

The generator can build a site as a draft, by its `--draft` switch or by `"draft": true` in the site's own `site.json`. Such a build is for the client's eyes: every page shows a draft strip, search engines are kept out, and proof that nobody has confirmed is shown, marked. Live, it would show that strip to every visitor, stay out of every search engine and state as proof what the company never confirmed; and for a site with a lead store, its form would keep no enquiry, since a draft goes up without the link to the store. A draft and a build to publish also share the generator's default output folder, so that folder holds whichever was built last.

So the publisher reads whether a build is a draft, and stops:

| Command | A build or version that is a draft |
|---|---|
| `dry-run <folder>` | Refused for the same reason as a real publish and in nearly the same words, with no plan. Exit code 1. |
| `publish <folder>` | Refused before anything is saved or sent. |
| `publish <folder> --draft-for-preview` | Goes up as a version to look at. The record says that it is a draft, and `publish`'s answer and `list` show `"draft": true`. It is not live and cannot become so. For a site with a lead store it goes up without the link to the store: [A draft and the lead store](#a-draft-and-the-lead-store). `dry-run` with the same flag plans the publish, and no call that makes it live. |
| `live <n>` | Refused, with nothing asked of Cloudflare. Nothing said beside it changes that: not `--force`, not `--form-without-token`. |
| `back --to <n>` | Refused in the same way, with nothing asked of Cloudflare. |
| `back` | The version before is known only once Cloudflare was asked what is live, so those reads are made. Then it stops: no copy is sent and no switch is asked for. A draft was never live through the publisher, so a plain `back` cannot arrive at one by itself; the stop is there all the same, in the one place every switch passes through. |
| `status` | If Cloudflare serves, whole or as a share of the traffic, a version that this record sent up as a draft, because somebody made it live there by hand, the answer has `"draftIsLive": true` and the log says so. It changes nothing; `live <n>`, with the version that should be live, puts it right. |
| `export <n>` | Writes the draft's files out like any version's, and says in its answer and its log that the version is a draft. |

To go live, build the site again without the draft setting, publish that build, and make that version live. The same files sent once as a draft and once as a build to publish are two versions: whether a version is a draft is part of its digest.

`--draft-for-preview` goes with `publish` and `dry-run` only. Beside any other command it is refused as a flag out of place, so that it cannot look as if it had been heard. It is also refused for a build that is no draft: it is for one case, and is not to become a habit on every publish.

Where a draft can be looked at: on the version's own address, which `preview <n>` gives. There is one only if version addresses are on (`"previews": true` in the settings, which is the default) and the account has a `workers.dev` subdomain. Without either, the draft is at Cloudflare and nobody can open it; `publish` says so when a draft got no address.

### What says that a build is a draft

Two things, and either one is enough:

- **`build.json`, beside the build folder.** The generator writes it with every build, next to `public/`, and it says `"draft": true` or `"draft": false`. The publisher is given `public/`, so it reads `../build.json`, beside the folder where it really lies. Nothing else in that file is read.
- **The pages themselves.** A page is a file whose name ends in `.html` or `.htm`. A page that holds an element with the attribute `data-draft` carries the draft strip, as the generator writes it into every page of a draft, and one such page makes the build a draft. Pages are read tag by tag, by the rules a browser reads tags by: the words `data-draft` in a text, a comment, a script, a style sheet, an end tag or another attribute's value are not the attribute. Where two readings are possible the careful one is taken: a strip inside `<noscript>` counts, and so does a tag that the end of the page cuts off. The same holds after anything that can make a browser read tags by other rules than plain HTML's: `<math>`, `<frameset>`, and an `<svg>` or a `<select>` that holds more than plain drawing elements or options. Which rules a browser is reading by from there on depends on the elements it holds open, so both readings are followed, and a strip that either finds counts: [Where it ends](#where-it-ends). What is looked at is what is hashed; the copy in the record and every upload are held to that hash.

Why both. `build.json` is one small file outside the folder that is sent: it is lost when `public/` is copied somewhere else, it can be left over from another build, and it can be changed by hand. The pages are what a visitor would get, and they cannot say "no draft" while they show the strip. So a `false` in `build.json`, or no `build.json`, never outweighs a page that carries the strip; the refusal then says that the file was changed by hand or belongs to another build. And a `true` in `build.json` holds also when no page shows a strip.

**What a missing `build.json` means: nothing.** The publisher takes any folder of static files, also one that no generator built, like `sample/site` here. So the file's absence is no sign of a draft, and no proof against one: the pages are read, and they decide. Had a missing file meant "refuse", every such folder would need a flag to get through, the flag would be given every time, and a flag that is given every time protects nothing. The dry run's last note says which of the two was read: `Not a draft: build.json beside the folder says "draft": false, and none of the 27 pages carries the draft strip`, or that there was no `build.json` and only the pages were read.

**What a `build.json` means that is there and cannot be read: stop.** That is a file that is not JSON (an empty one too), that holds a list, a bare value or `null` in place of what the generator writes, that has no `"draft"` or says something other than `true` or `false` for it, that is a link, a folder or anything else that is no plain file, that cannot be opened, or that is larger than 64 MiB. The one written statement on the matter is lost, or was changed, and the publisher does not guess. If a page carries the strip, the build is a draft. If none does, nobody can tell, and nothing is planned, saved or sent, with or without `--draft-for-preview`, until the site is built again. One other way out is named in the refusal, for a folder that something else built and a `build.json` beside it that is not the generator's: move that file away, and the pages alone are read.

### A draft and the lead store

**A draft never reaches the real lead store.** For a site with a lead store, a draft's version goes up without the link to the store: the binding `LEAD_STORE` is left out of what "create a version" is sent, so the draft's script has no way to the store at all, whatever token the Worker holds.

What the form on a draft's address does instead: it answers as the form function answers for a site with no store, at once: 503, `not_configured`, "We could not take your details just now. Please write to us directly." Nothing is kept, the store is not asked, and the host's log says that no lead store is set. That the page is a draft is said by the strip on the page, not by the form. A sentence of the form's own for a draft ("this is a draft, nothing was sent") would be a change to the form function in the shared core, and is not made here.

Why the link is left out, and not the token. The token is what Cloudflare carries from the most recent upload to the next one. A draft still asks for it, so that the version that goes up after the draft finds a token to carry; a draft that left it out would break that chain, and the site's next version would lose its form. The link is named anew in every version, so leaving it out of one costs the next one nothing. So a draft may well hold the token, and the record may say `carried` for it: it still reaches nothing. `publish` says so in its log each time a draft goes up, and its answer has `"leadStore": { "service": "lead-store", "token": "carried", "linked": false }`. The record marks each such copy (`leadStoreLink: false`).

Before this, a draft was linked like any version. A draft first published after the token was set carried the token, and an enquiry sent from its preview address was kept in the real store, among the real ones. `test/store-token.test.js` and `test/store-token-whole-path.test.js` publish such a draft, send an enquiry from its address and look into the store; with the link put back into a draft's upload, those tests fail. A copy of a draft that an earlier publisher sent up is still linked at Cloudflare until Cloudflare clears it; the record does not mark such a copy as unlinked, and the refusals for it say that it would reach the store (a test takes the mark off a draft's copy in the record to see that). Nothing has been published for real, so no such copy exists anywhere.

### Where it ends

- **A draft whose pages were rewritten by hand to drop the strip, and whose `build.json` is gone or was rewritten too, is a build like any other to the publisher.** It still keeps search engines out and still shows unconfirmed proof. Neither is looked at: a `noindex` or a closed `robots.txt` can be meant, and nothing tells unconfirmed proof from confirmed. Build a site with the generator, and publish what it built.
- **The strip is the generator's, and the attribute is taken.** If the generator ever marked a draft's pages in another way, the pages would no longer speak, and only `build.json` would. `test/go-live-draft.test.js` at the top of the repository builds a real draft and fails when the two parts drift apart. And a site that puts `data-draft` on an element for a purpose of its own, also one that no visitor sees, like an element inside `<template>`, is a draft to the publisher, and is not published until the attribute has another name. The reading is no browser: it follows the rules for comments, scripts and style sheets, and the tests hold it to pages written oddly on purpose, but a page that a browser mends in ways not tried here could be read differently. The generator writes no such page.
- **After `<math>`, `<frameset>`, or an `<svg>` or `<select>` with other things in it, the reading errs on the side of "draft".** A browser reads `<style>`, `<title>`, `<script>` and `<![CDATA[` one way in HTML and another inside a drawing or a formula, and which of the two it is in can turn on an end tag that it passes over or a `<p>` that closes an `<svg>`. The first version of this reading kept count of `<svg>` and `</svg>` and so could be led past a strip that a browser shows: `<svg><p><style><!--</style><aside data-draft>` was one such page, found by setting the reading against a browser on random pages. Now both readings are followed from the first such place to the end of the page. The price is a page that is no draft and is read as one: it would need, after such a place, a script, a style sheet, a title, a text box or another element whose content is text (`<xmp>`, `<iframe>`, `<noembed>`, `<noframes>`, `<plaintext>`), or a `<![CDATA[` stretch, whose own text holds a whole tag with `data-draft` in it. An `<svg>` of plain drawing elements, each closed, and a `<select>` of options do not start this: after them the reading is plain HTML again. What was tried: 240,000 random pages against Chromium 158, with scripts on and off, and 40,000 more that were put together from the places named here, and no page in which the browser built an element with the attribute and the reading found none. Not tried: any other browser. An older browser passes over most tags inside `<select>`; the reading follows that from the rules, not from a trial.
- **The record's own statement is trusted.** `live` and `back` read `"draft"` on the version in the publisher's record, and open no file for a version that has `true` or `false` there. A version with neither, as in a record written before this stop existed, is judged by our own copy of its pages; if that copy cannot be read, nothing is switched. One case is let through unread: `back` to a version that the history shows was live before, since a way back must not wait on a read, and going back shows visitors nothing new. A record changed by hand to say `false` for a draft is believed: the record is the publisher's own, and whoever can write it can do more than this.
- **A copy of the publisher from before this stop does not know of drafts.** Run on the same record, it would make a draft's version live. Use one copy of the publisher per record, this one or a later one.
- **A folder written by `export` has no `build.json`.** `export` says that the version is a draft. Published again, the folder is a draft by its pages if they carry the strip. A draft by `build.json` alone, with no strip in any page, would come back out as a build like any other.
- **Cloudflare does not know of drafts.** A draft's version is a version like any other there, and can be deployed in the dashboard or with Cloudflare's own tool. The publisher cannot stop that. `status` reports it when what is served is the version this record sent up. One way there is easy to take by mistake, and `status` cannot see it: `wrangler secret put`, the form that deploys, makes a new version from the most recently uploaded one and makes it live at once, as that tool's code has it. If the most recent upload is a draft, a copy of the draft is live under an id that the record does not know. `status` then shows that Cloudflare and the record are not in step, and for a site with a lead store its log says what the record can say: which version the most recent upload was, and that it is a draft. That is a guess at what happened, said as one; the record cannot know what somebody made live elsewhere. Set a secret with `store-token` or with `wrangler versions secret put`, neither of which deploys anything ([The first publish](#the-first-publish)), and after a draft went up, publish the build that is to go live before any secret is set with the deploying form.
- **A draft's preview is a working site on a public address.** Whoever has the address sees it, with everything on it but a form that keeps something: [A draft and the lead store](#a-draft-and-the-lead-store). One thing the publisher does not do on its own: a draft that went up before the token was set is not sent again to pick the token up when the same draft is published a second time, as a build to publish would be. A draft is never made live and reaches no store, so it has no use for a token of its own; it asks for one only to hand it on.

## Settings

One small JSON file per site, with no key in it. A settings file that has any field named like a key (token, secret, password, api key, authorization, credential) is refused.

| Field | Meaning |
|---|---|
| `site` | Our own id for the site, and the name of its record folder. |
| `workerName` | The Worker's name on Cloudflare. Default: the site id. At most 54 characters. Once a site has a record, it cannot be changed. |
| `adoptWorker` | `true` says that a Worker of that name, already on the account, is this site's to take up. Default `false`. Only looked at before a site's first version. See [Which Worker a site may touch](#which-worker-a-site-may-touch). |
| `accountId` | The Cloudflare account, 32 hexadecimal characters. Not a secret. May come from the variable `CLOUDFLARE_ACCOUNT_ID` instead. |
| `previews` | Whether each version gets an address of its own. Default `true`. Such an address is public to whoever has it. |
| `workersDev` | Whether the live site also answers at the Worker's own `workers.dev` address. Default `false`. For a trial site that has no domain yet. |
| `compatibilityDate` | The Workers runtime date the script is written for. |
| `handler` | Path of the Worker's script, relative to the settings file, and inside that file's folder: no link on the way, and no second name for a file that lies elsewhere. One regular file of at most 10 MiB, an ES module with a default export, no imports. Leave it out for a site with files only: a built-in script that only hands requests to the files goes up in its place, since a version needs a script. |
| `handlerPaths` | The paths the script runs first for, like `["/api/forms/*"]`. Up to 100, each starting with `/` or `!/`. |
| `leadStore` | For a site whose form keeps its enquiries in the lead store: `{ "service": "lead-store" }`, the name of the store's Worker on the same account. Needs a `handler`. Leave it out for a site with no lead store: such a site is published exactly as before. The store's token is not a setting, and has no place in this file. See [The lead store](#the-lead-store). |
| `htmlHandling` | Cloudflare's `html_handling`. Default `auto-trailing-slash`. |
| `notFoundHandling` | Cloudflare's `not_found_handling`. Default `404-page`. |
| `plan` | `free` or `paid`: 20,000 or 100,000 files a version. Default `paid`. |

`sample/site.settings.json` is a working example, with `sample/site` as its build and `sample/lead-form.js` as a stand-in for the form function.

### The build folder

Any folder of static files. `_headers` and `_redirects` at its top are read as rules and sent beside the script; they are not served as files. The publisher refuses what should not be public or cannot be sent safely:

- links, and files with a second name elsewhere (hard links): a build must hold files of its own;
- hidden files and folders, except `.well-known`;
- a short list of names that are almost never meant to be public: `env`, `wrangler.toml` and its JSON forms, `package.json`, `package-lock.json`, private key files (`id_rsa` and the like, `.pem`, `.key`, `.p12`, `.pfx`), database dumps (`.sql`, `.sqlite`), leftovers (`.bak`, `.swp`, `.orig`, a name ending in `~`), and a `node_modules` folder;
- names with characters outside letters, digits, `.`, `_`, `~` and `-`;
- files over 25 MiB, and rule files over 3 MiB. The size is looked at before the file is read;
- more files than a version takes. The count stops the read as soon as it is passed.

That list of names is a short refuse-list, not a guard: **whatever else is in the folder is published.** And two things in a build are powers, not just files: `_redirects` can send any address of the site elsewhere, and `.well-known` can answer checks that prove control of the domain, such as a certificate authority's. Whoever writes the build holds both.

### The script and the form paths

The script runs first for the paths in `handlerPaths`. For every other address Cloudflare looks for a file first.

One thing to build the real form function to: per Cloudflare's pages, when a Worker has a script, an address that matches no file goes to the script too ("With default asset-first routing, a missing asset goes to the selected version's fetch() handler if you have a Worker script"). So the function must end by handing anything that is not its own to the files, `return env.ASSETS.fetch(request)`, or the site's not-found page is never served. The stand-in does this.

## The lead store

A site's form function keeps an enquiry only if two things reach it at Cloudflare: a link to the lead store's Worker, which it reads as `env.LEAD_STORE`, and the site's own write token for the store, the secret `env.LEAD_STORE_TOKEN`. With `"leadStore": { "service": "<the store's Worker>" }` in a site's settings, the publisher sees to both, in two different ways.

**The link is named in every version that is no draft.** A draft's version names none: [A draft and the lead store](#a-draft-and-the-lead-store). The body of "create a version" lists it beside the files: `{"type": "service", "name": "LEAD_STORE", "service": "<the store's Worker>"}`. The publisher looks whether a Worker of that name is on the account before it saves a build, before it makes a Worker for a version that names the store, and before it sends any copy of such a version, also one that goes up again for `live` or `back`. If there is none it stops: a new build is not saved and uses up no version number, no Worker is made, no file is sent, and no version is made live. No word opens that, since `--form-without-token` is about the token and not about the store. One case goes on all the same, and says so: the way back to a version that was live before, which switches to the copy that Cloudflare holds. The look cannot tell a lead store from any other Worker of that name. The publisher never changes that Worker. The store's name is part of what a version is: it is in the digest, so a change of store is a new version, and a version that goes up again later goes up with the store it was saved with.

**`publish`, `live` and `back` never hold the token.** It is not in the settings, the environment, the record, a log line or any call of theirs. (One command does hold it, for the length of one run and in one call: `store-token`, which sets a new site's token. It has [a section of its own](#the-stores-token-without-a-person).) Each version asks Cloudflare to carry it over from the version before: `{"type": "inherit", "name": "LEAD_STORE_TOKEN", "version_id": "latest"}`. "Latest" is the most recently uploaded version of the Worker, live or not. Cloudflare refuses that with its error 10057 when there is none to carry ("If an inherit binding cannot be resolved, the upload fails with error 10057"), as far as its pages were read; or it takes the version. A yes alone is not taken for "the version has the token": nobody here has seen the real call answer, so the publisher reads the bindings that the answer lists for the new version. All the record holds about the token is, for each copy that went up, one of three words, and beside `not set` a mark (`tokenLeftOut`) when Cloudflare made the copy and left the token out rather than refuse:

| `leadStore.token` | What happened | `live` |
|---|---|---|
| `carried` | Cloudflare took the version, and its answer lists `LEAD_STORE_TOKEN` among the version's bindings as a value a script can read. | goes |
| `not set` | Cloudflare refused to carry a token (error 10057) and the version went up without; or it took the version, and the bindings in its answer do not hold the token. | stops |
| `not confirmed` | Cloudflare took the version, and its answer does not show whether the token is in it: it has no list of bindings, or the list names the token as something other than a value. (A list that is there and does not name the token is `not set`.) A copy that a record written before this reading noted as `carried` counts as this too. | stops |

`list` and the answers of `publish`, `live` and `back` show it, and `status` shows it for the copy that is served. This rests on one thing that only a real run can show: that the answer to "create a version" lists the version's bindings, a secret among them by name. If it does not, every copy that Cloudflare takes with the token asked for reads `not confirmed`, `live` stops at each, and the reading has to be changed before a site can go live without `--form-without-token`. That is the safe way to be wrong; the other way, a record that says `carried` for a version without a token, is the one this closes.

### The first publish

A first version has no version before it, and Cloudflare takes no secret for a Worker that has no version yet (its own tool says: "Please upload a version before modifying a secret"). So the order is fixed:

1. `publish`. Cloudflare refuses to carry a token, the file list is registered once more, and the version goes up with the link alone. The log says so, and the answer has `"token": "not set"`.
2. **The site's write token is set at Cloudflare**, as the secret `LEAD_STORE_TOKEN` of the site's Worker. `store-token` does that with no person: it has the lead store make the token and sets it, in one run ([The store's token without a person](#the-stores-token-without-a-person)). By hand, somebody who holds the token does it with Cloudflare's own command-line tool: `wrangler versions secret put LEAD_STORE_TOKEN --name <the site's Worker>`, which asks for the value. Either way a new version is made from the latest one with the secret added, as that tool's code has it, and nothing is deployed. `publish` and `live` do not set it.
3. `live 1`, or `publish` of the same build again. The publisher asks once more for the token to be carried over, and now the same bytes go up as a new copy of version 1 that has it. From then on every later version carries it at the first try. `publish` makes nothing live: if version 1 was live already, visitors still get the copy without the token until `live 1` is run, and every answer says so ([A version and its copies](#a-version-and-its-copies)).

By hand, use the form of the tool that does not deploy. `wrangler secret put`, and a secret saved with "Deploy" in the dashboard, make their new version live at once: for a site with nothing live that publishes it, and for a live site it puts something live that the record does not know, which `status` then reports as not in step. `live <n>` puts that right.

### Until the token is set

- **The form tells each visitor to write to you directly**, at once: 503, `not_configured`, "We could not take your details just now. Please write to us directly." The store is not asked, nothing is kept, and the host's log names the missing token. This is the form function's own rule (core 0.3.1), the same answer as with no store at all. Before, it asked the store without a token, was refused twice, and told the visitor to try again, which could not work.
- **`live` stops** at a version whose form could keep nothing, and says how to set the token. A site should not go live with a form that looks as if it worked. `live <n> --form-without-token` (in code: `makeLive(n, { withoutToken: true })`) goes live all the same, for a site that is wanted up before its store is ready; the log then says what that means.
- **`back` goes back, and to nothing else.** The next section has the rule.

### Going live and going back without a token

One rule, in the one place every switch passes through: no version goes live with a form that keeps nothing, unless somebody said so in so many words. "Without a token" means that the newest copy of the version, the one a switch would make live, is `not set` or `not confirmed`.

| Command | The version was live before | The version was never live |
|---|---|---|
| `live <n>` | Stops. `--form-without-token` goes on. | Stops. `--form-without-token` goes on. |
| `back` (the version before) | Goes back, with no word. | Cannot happen: the version before was live. |
| `back --to <n>` | Goes back, with no word. | Stops, as `live <n>` does, and takes no word: use `live <n> --form-without-token`. |

**The way back is `back` to a version that the record's history shows was live before.** It puts nothing before visitors that somebody did not once put live, so it needs no word. The log says, each time, that the version goes live without a token, that its form tells each visitor to write directly, and how to set the token.

**No failure on the way to a token stops the way back.** On the way, the publisher asks Cloudflare whether there is a token by now, as `live` does, by sending the copy once more with the token asked for. If there is one, the site goes back to a copy that carries it. If Cloudflare refuses for want of one, the site goes back to the copy that Cloudflare holds. If Cloudflare makes the copy that was asked for and leaves the token out, or its answer does not show the token, the site goes back to that new copy: the same files, and no token that anybody here can vouch for. And if the question cannot be put at all, because the upload fails, the connection drops, our own copy is damaged or the lead store cannot be looked up, the log says so and the site still goes back to the copy that Cloudflare holds.

It does wait for Cloudflare's answer to the question, as for the answer to any call: a Cloudflare that does not answer holds a call for as long as the publisher waits on any call, two minutes a try and three tries for a call that may be repeated, before the question is given up and the switch is asked for. That is a choice. Asking first brings the site back with a form that keeps enquiries wherever a token is there by now, for a few seconds on an ordinary day; on a day when Cloudflare hangs it costs minutes, and the switch itself would hang then too. The other way, to switch first and ask afterwards, is not built.

What stops the way back, since going on would be worse:

- The Worker of that name is no longer this site's own ([Which Worker a site may touch](#which-worker-a-site-may-touch)). Nothing is switched on another's Worker.
- A copy went up and what followed failed: then the newest copy is one that could not be checked, and it is the copy a switch would name.
- Cloudflare no longer holds the version, and our own copy cannot be sent again. There is then nothing to go back to. One part of this is untried: what Cloudflare answers for a version it has deleted. If that is not a 404, the look at the version stops the way back.
- The switch itself is refused or fails.
- The version is a draft.

And what stops any switch before it begins stops this one: another run that holds the lock, a look at the Worker that fails, a switch that was cut off earlier and left something live that the record does not expect, and, for a plain `back`, a failed look at what is live, or Cloudflare serving another version than the record has as live, since "the version before" is then not known.

**`back --to <n>` to a version that was never live is no way back.** It is `live <n>` by another name, so it stops where `live <n>` stops, and a failure on the way stops it too. `back` takes no `--form-without-token`: the command line refuses the flag beside any command but `live`, so that it cannot look as if it had been heard.

### A version and its copies

A version is one build under one number. It can have more than one copy at Cloudflare: the same bytes sent again, to pick the token up or because Cloudflare had deleted the first. The record keeps each copy's id, how it stands to the token, and which copy is live.

What a command says about a live version's token is said of **the copy that visitors get**. If a live version was sent again and no switch followed, as after `publish` of the same build once the token is set, the answer shows both:

```json
{ "version": 1, "live": true, "newerCopyNotLive": true,
  "leadStore": { "service": "lead-store", "token": "not set", "tokenOfNewestCopy": "carried" } }
```

and the log says that visitors still get the copy without the token, and that `live 1` switches to the newer one. Where the newer copy is no better for the form than the one that is served, the log says that nothing needs doing, and does not say to switch. `status` shows `leadStore.token` for the copy that Cloudflare serves, as the record noted it when that copy went up, and `newerCopyNotLive` too: "in step" means only that the record and Cloudflare name the same copy as live. When Cloudflare serves a version that this record did not send, `leadStore.token` is `null`: nobody here knows. (`leadStore` is there when the version that is served, or else the one the record has as live, names a store.)

`cloudflareVersionId` and `previewUrl` in the answer about a version (`publish`, `list`, `live`, `back`) are the newest copy's, the one a switch would make live; `liveCloudflareVersionId` is there when that is not the copy visitors get. In the answer of `status`, `cloudflareVersionId` is what Cloudflare serves.

Why this way and not another: the publisher could have taken the token and sent it as a secret of every version. Then it would pass through each publish, each `live` and each `back`, their environment and their calls, and it would have to be kept somewhere between them. Carried over by Cloudflare, it is in none of them, and the tests search for it everywhere they write. The one place where it does pass through this module is `store-token`: in one variable for the length of one run, in one call that goes out once, kept nowhere, with a search of its own. (A run whose token Cloudflare refuses withdraws that token; the next run has a new one, in a call of its own.)

### What it does not do

- **A version keeps the token it went up with.** If the token is replaced at Cloudflare, later versions carry the new one, and versions that went up before still hold the old one. Taking the site back to one of those brings the old token back with it; if the store no longer takes that token, the form answers "try again, or write to us directly" until a newer version is live again. The publisher cannot see this: `live` and `back` never see a token, and `store-token` keeps none.
- **It sends no plain settings to the script.** The form function also reads `LEAD_PATH`, `THANKS_PATH`, `ALLOWED_ORIGIN` and `VISITOR_COOKIE`, and an optional rate-limit binding. None is sent, so the function's own defaults hold: the form's address is `/api/lead`, the thank-you page comes from the form itself, and the cookie that recognises a returning visitor stays off, also for a site whose settings ask for it. A site whose form has another address cannot be published as it is.
- **It cannot tell why Cloudflare has no token, only what its own record shows.** A message gives the reason as far as the record reaches: the Worker has no token; the upload just before was a version that names no lead store, which carries no token on, so a token set earlier did not get past it; or the upload before carried one, so it was taken away at Cloudflare or a version the record does not know went up in between. "The upload before" is the one before the copy, when the copy went up; when `live` or `back` has just asked again and something went up since, it is the most recent upload.
- **Asking for the token can leave a copy behind.** The only way to ask whether there is a token is to ask Cloudflare to make a version that carries it. If Cloudflare refuses when there is none, as its pages say, the question costs nothing. If it makes the version without the token, or its answer does not show the token, each `live`, `back` or repeated `publish` of a version that still waits leaves one more copy at Cloudflare, noted in the record as `not set` or `not confirmed`. That newest copy is the one a switch then names, with `live <n> --form-without-token` and on the way back; the copies before it stay unused. Nothing is lost by it: every copy holds the same files, and old versions are cleared by Cloudflare's own rule.
- **A publish that stops after the build was saved keeps its version number.** A missing lead store stops before anything is saved. A refusal later on, at the Worker, the file list or the version, leaves a saved version that was never sent; the same build published again is taken up under that number, and another build gets the next one.
- **`publish`, `live` and `back` do not set the token.** `store-token` sets a new site's first one. Replacing a token that is set is not built: [Not built](#not-built).
- **It does not put the lead store on the account.** That is the lead store's own step (`lead-store/README.md`). Adding a site to the store and having the store make its token is what `store-token` does, through the store's own admin interface.

`sample/with-lead-store.settings.json` is the sample site with a lead store named, and `sample/lead-form-to-store.js` a stand-in form function that passes an enquiry on to it. `node bin/publisher.js dry-run sample/site --settings sample/with-lead-store.settings.json` prints the calls of its first publish.

## The store's token without a person

A site that `publish` puts up keeps enquiries only once its write token for the lead store is set at Cloudflare. `store-token` is the one step that does that with nobody in it:

```
publisher store-token --settings <file> --state <dir> --store-url <address> [--store-site <file>] --real
```

1. It adds the site to the lead store, if the store does not have it. `--store-site` names a JSON file with the site's settings there, as the store's own read-me lists them (`name`, `origin`, `notify_to` and the rest). A site that the store has already is left exactly as it is, and the file is not needed.
2. It has the store make a write token for the site.
3. It sets that token at Cloudflare as the secret `LEAD_STORE_TOKEN` of the site's own Worker, in a new version that is not live.

Then `live <n>` picks the token up as it always did: it sends its copy once more, Cloudflare carries the token into it, and the version goes live with a form that keeps what it is sent. From the first publish to that form, nobody sets anything by hand:

```
publisher publish <folder> ...      # version 1, "token": "not set"
publisher store-token ... --store-url <address> --store-site <file>
publisher live 1 ...                # "token": "carried"
```

**It is no way past the stop in `live`.** The step makes nothing live, sends no build, and writes nothing into the record that `live` or `back` read: they go on reading the bindings of a copy that they themselves sent, as before. If the step fails, `live` stops where it stopped. `back` goes on asking Cloudflare about the token before it switches, unchanged.

What it needs:

- **A site with a lead store that was published at least once.** Cloudflare takes no secret for a Worker with no version, so the step refuses a site with no record of an upload, before it asks anybody anything.
- **`--store-url`: the address where the lead store's admin interface answers.** An https address with no name, password or query in it, or an address on this machine for the tests. Never Cloudflare's own interface, and never the address that this run's calls to Cloudflare go to. Where that address is, for a real store, is open: [Not built](#not-built).
- **The store's admin token, in the environment variable `LEAD_STORE_ADMIN_TOKEN`**, and nowhere else. And Cloudflare's key, as for every command that calls Cloudflare ([The key](#the-key)).

Its answer, as JSON. When it set a token: `site`, `worker`, `leadStore`, `storeSite` (`added` or `there already`), `token` (`set`), `changed` (`true`), `tokenId`, `cloudflareVersionId` (the version that holds the secret), `shownByCloudflare`, `nextLive` (the version to make live). When there was nothing to do: `site`, `worker`, `leadStore`, `token` (`already set`), `changed` (`false`), `tokenId`, `cloudflareVersionId`, `nextLive`, and `otherWriteTokensInUse` when the store lists write tokens for the site that the step did not set.

### The token is shown to nobody and written nowhere

The token exists in one variable for the length of one run: it comes out of the store's answer and goes into the body of one call to Cloudflare, which goes out once. It is never logged, printed, returned, thrown or written, also when a call fails and repeats what it was sent:

- The call that asks the store for it puts nothing of the store's answer into any message, whether the store says yes or no, but the store's own short word for a refusal (`invalid`, `forbidden` and the like), and that only if it is one of the words that the store's own code answers with.
- The call that sets it at Cloudflare blanks it from whatever comes back, a failure, an answer that breaks off or a yes, and the description of that call that the module keeps holds a placeholder in its place. It is sent once and never tried again by itself, also when Cloudflare answers that it is busy (429): the token is then withdrawn, and the next run is the second try.
- The record keeps the token's **id at the store** and nothing else of it: the first twelve characters of the hash that the store keeps, which the store itself lists for each token. The token cannot be had from it. That id is in the step's answer and its log, so that a person can find the token in the store's list.

`<state>/<site>/record.json` gets one more field, `storeToken`: what the step set (`set`: the run's name, the token's label and id at the store, the Cloudflare version that holds it, when), or what a run that was cut off was doing (`open`). Each also keeps a mark of the store's address (`store`: twelve characters of a hash, from which the address cannot be had), so that a note is not settled at another store than the one it was made at.

Every test in `store-token.test.js` and `store-token-halfway.test.js`, and the two tests in `store-token-cli.test.js` that run the step through the commands, end with the same search (`test/with-store-token.js`): each token that the stand-in store ever showed, whole, in pieces of sixteen characters, in base64, hexadecimal and percent-encoded, is looked for in every log line that was ever written, every returned value, every error with its stack, its cause and every field however deep, everything the command line printed, every file under the test's folder as it is at the end, and every address, header, body and answer on the wire. On this side it may be in one place only, the body of the call that sets it, and in one such call and no more. What comes back is the other side's text, and there it may be in two answers: the store's that showed it, and Cloudflare's to the call that carried it, where the tests have Cloudflare quote the request back, in a refusal, in an answer that breaks off and in a yes, to see that the quote is blanked before anything is made of it. `store-token-whole-path.test.js` has a search of its own over what the commands printed, wrote and sent. Not searched: a file as it was between two writes.

**The store's admin token** opens every site's enquiries, so it gets the rules of Cloudflare's key: read from its variable at the moment of each call, with a pasted space or line break cut off, sent in one header, blanked from every message and from a refusal that repeats it, never written. The module itself, not only the command line, sends it to no address that is not https or on this machine, and follows no redirect with it. It is not sent to Cloudflare's interface, nor to the address that the run's calls to Cloudflare go to (the names of this machine count as one place there), whatever is given as the store's address; and the search above looks for it in everything that went to Cloudflare, and for Cloudflare's key in everything that went to the store. Any other https address is taken as it is given: [Not built](#not-built).

### Stopped halfway

Two things must never happen. A token that is valid at the store and set nowhere is a spare key, so a second token must not be made beside it. And a token that Cloudflare holds must not be withdrawn at the store: a version keeps the token it went up with, so the form would fail while the record still said `carried`. So the step writes down what it is about to do before it does it (in the record, `storeToken.open`, with `step`: `minting`, `sending` or `refused`), and a run that finds such a note settles it before anything else. At most one token of the step is valid at any time, and none is made while the fate of an earlier one is open. The record is written to the disk before the call that the note is about goes out, so that the note is there again after the machine went down.

| Where a run stopped | What it leaves | What the next run does |
|---|---|---|
| The site was added, and the store refused to make a token | The site at the store, no token, nothing at Cloudflare | Starts afresh; the site is there already. |
| The store was asked for a token and no answer came, or one that is no token | Perhaps one valid token that reached nobody. The note says `minting`. | Withdraws any token with that run's label, then makes a new one. No token reached that run, so none can be at Cloudflare. If the store lists no such token and no answer came at all, the call may still be under way: the run makes nothing and says when to run again, five minutes after the store was asked. |
| Cloudflare refused the secret (a 4xx other than 408; a 429 too) | Nothing: the note is set to `refused` and the token is withdrawn at once. If the store cannot be reached for that, the token stays valid and the note stays. | Withdraws that token first, if it is still there, then starts afresh. |
| The call to Cloudflare was lost, a server error came back, or the answer broke off | One valid token whose fate is not known. It is left valid, so that a form works if it did arrive. The note says `sending`. | Asks Cloudflare for the Worker's versions. The call that sets the secret tags its version with the run's name (`store-token-<run>`). If a version with that tag is there, the token is kept and nothing more is made. If not, the token is withdrawn and a new one is set, but only when the call is surely over and the list is whole (below). |
| The secret is set, and `live` or a publish after it failed | The token, set. | Nothing to do: `store-token` says `already set`, and `live` or `publish` is simply run again. (Unless what failed is that the copy went up without the token, or that Cloudflare had none to carry: see below.) |
| The step is run a second time | | Changes nothing: one look at the Worker, one look at the store's list, no token made, no call that sets anything. |
| Two runs at once, or a run beside `publish`, `live` or `back` | | The second is refused by the site's lock ([Our own record](#our-own-record)) before it asks anybody anything. Tried: a second run of the step, and a `publish`, beside a run of the step. The lock is the same one for every command. |

Where a run cannot tell, or is not the one to mend it, it stops, leaves the token valid and changes nothing:

- Cloudflare or the store cannot be asked.
- **A call got no answer, and may still be under way.** A run that was killed, a lost connection, a timeout, or a gateway's answer in the service's place (408, 502, 503, 504) says nothing of what the service does with the call. A token that is withdrawn while its call to Cloudflare is still under way could arrive after, in the Worker's newest version, and `live` would carry a token that the store refuses. A new token made while the store may still make the first would leave two valid. So for five minutes after such a call went out, "it is not there" does not count: the run changes nothing and says when to run again. Where the store itself answered (a server error of its own, an answer that cannot be used), that call is over, the note says so, and the next run does not wait. A call to Cloudflare that left open what was done is never taken to be over before the five minutes, whatever answered: a version may be made after a server error, and not be listed at once.
- **Cloudflare's list of versions is not whole, or does not end with the site's own last copy.** Every copy that `publish` and `live` send is tagged `build-<n>`. "The run's version is not there" is read from a list only if every entry of it has an id and a number that can be read, and its newest version, the one with the highest number, is the copy that the record sent up last, under its tag. A list without tags, a list that is cut short, and a list whose newest version the record does not know (one made by hand, or the run's own with its tag lost) cannot show that. The step names the run's tag and two ways on: `live` for the newest version, which sends the record's own copy up and stops if it carries no token, after which the step can read the list; or a look at the Worker's versions by hand, and the token withdrawn at the store if none is of that run, after which the next run clears the note and starts afresh.
- **A note is open, and the address given for the store is not the one the note was made at.** Another store would have none of that note's tokens and would seem to say that nothing is left to settle. The step asks it nothing, names the token's label (and its id, if the store had answered), and says to run with the address of the store that was asked. Two ways of writing one address are one address: a slash at the end, capitals in the name, the port of its kind written out, the names of this machine. A store that itself moved to a new address is not told from another store, and ends by hand ([Not built](#not-built)). The same for a token that is set and is not in use at a store with another address: the step says that it is another store, not that the token was withdrawn.
- **The list shows no version of the run, and yet the record says that a copy which went up since carries a token.** One of the two is not as the step takes it to be.
- **The store has a write token in use that the step has no note of**: one made by hand, or by a run whose record was lost. The step makes no second one beside it and says which it is. If that token is set at Cloudflare, nothing is left to do; if it is set nowhere, withdraw it at the store and run the step again.
- **The token that the step set is no longer in use at the store**: it was withdrawn there, or the site was removed. The Worker still holds it. The step says so and replaces nothing.
- **The record says that copies went up carrying a token, and the store has no write token in use for the site.** Those copies hold a token that the store no longer takes, or the address given is not the store they were set up against. A fresh token would leave them as they are, with `carried` in the record and a form that keeps nothing, so none is made and the site is not added.
- **The step's token is in use, and the copy that went up last, after it was set, went up without it.** Cloudflare carries a secret from the most recent upload only, so an upload that named no lead store (a publish while the settings named none, or a version saved before the site had one and sent again) breaks the chain, and so would a secret's version that does not hold the secret. The step says which of the two it met: a copy of a version that names no lead store, or a copy whose bindings Cloudflare's answer lists without the token. Of the second it cannot tell whether the secret is gone or Cloudflare's answers do not list a secret that a version holds, and says so. The step reads it from the record: the newest copy that went up after the token was set is noted as `not set`, or is of a version that names no lead store and so has no note of a token at all. A copy that reads `not confirmed` does not count as broken. `live` then says to run `store-token`; `store-token` does not answer `already set` to that, which would send the two round in a circle, but says what happened. Versions that went up before may still hold the token, so it is not withdrawn, and no second one is made. **What the record does not show, the step cannot see:** if the secret was taken out at Cloudflare, `live` is refused the token and records no copy, and the step still answers `already set`. So that answer says, each time while the version to go live has no copy that carries the token, what a stop of `live` then means and that the rest is by hand.
- **A note is open, and the Worker of the site's name is no longer the one in the record.** What only the store can settle is settled first all the same: a token that reached nobody (`minting`) or that Cloudflare refused (`refused`) is withdrawn. A token that was sent (`sending`) is left valid, since only that Worker's versions could say what became of it; the run says that it is there, and to withdraw it at the store if the Worker is gone for good. Once it is withdrawn there, the next run clears the note.

The first of these is put right by running the step again once Cloudflare and the store answer. For the others there is no command that puts it right, and what is left is by hand: [Not built](#not-built).

And one answer of Cloudflare's that the step does not take at its word: **a yes that does not show the secret.** Cloudflare made a version, and its answer lists the version's bindings without the secret, lists none at all, or lists the secret's name under a type that the step does not know. Whether the version holds the token is then not known, and a token that Cloudflare may hold is not withdrawn: the token is kept, the step answers `"shownByCloudflare": false` and says which of the three it was. The proof is `live`, which reads the bindings of its own copy as before and stops without the token. A run that was cut off after the same call keeps the token in the same way, on finding the version under its tag.

The Worker is held to the record as by every command: a look at the Worker of the settings' name, its id compared with the record's. The two calls about the secret then name the Worker **by that id**, not by its name, so a Worker made anew under the name in the moments between gets nothing; Cloudflare answers that the old one is gone, and the token is withdrawn.

### Not built

- **Replacing a token.** The step sets a new site's first token. A second token for a site whose form works needs an order of its own: the new one set at Cloudflare, a new copy live, and only then the old one withdrawn, since every version keeps the token it went up with and the way back leads to old versions. That is not here. So four things end with work by hand: a token of the step's that was withdrawn, copies that carry a token the store no longer takes, a chain that an upload without the token broke, and a secret that was taken out at Cloudflare (or that the version made for it never held), which shows only as `live` stopping for want of a token after the step said `already set`. By hand it is: a new write token made at the store, set with Cloudflare's own tool (`wrangler versions secret put LEAD_STORE_TOKEN --name <the Worker>`), and a new version published and made live, since `live` does not send a copy again that the record has as `carried`. After that `store-token` has nothing more to do for the site. For a token of its own that was withdrawn, and for copies that carry a token the store no longer takes, it goes on refusing; after a broken chain it answers `already set` again once a newer copy reads `carried`, and names the token made by hand under `otherWriteTokensInUse`.
- **Taking a token out, or changing a site that the store already has.**
- **Where the store's admin interface answers.** The lead store's read-me says that the store should have no public address at all; a site reaches it over the link, with no address. The step needs an address for the admin interface and takes whichever it is given. Whether that is a route of the store behind an access rule, a tunnel, or something else is not settled anywhere in this repository, and it decides who can reach the interface that opens every site's enquiries. This is a decision for the people who run the store. Nothing under `lead-store/` was changed for the step.
- **A check that `--store-url` is the store.** An https address that is not Cloudflare's interface is all the command asks for. Any other wrong address would be shown the admin token; and a store that is not the site's (a trial store, say) would be asked for a token that the real one does not know. Keep the address where the settings are kept, not typed by hand.
- **A store that moves to a new address while a note is open.** The step cannot tell a moved store from another one, and stops each time. By hand: withdraw the token that the step names at the store, if it is in use there, and take the entry `open` out of `storeToken` in the site's record; the next run starts afresh.
- **Settings that no longer name a lead store, with a note still open.** The step refuses such settings before it reads the record, so the note is not settled until they name the store again.

And what the step cannot close:

- **A request that is still on its way when the next run begins.** If a run dies while Cloudflare is still working on the secret, and the next run asks for the versions before that work is done, it finds no version of that run, withdraws the token and sets a new one; the first request, arriving after the second, would leave a withdrawn token in the most recent version, and the next upload would carry that. The record would say `carried` and the store would refuse the form's enquiries: the visitor is told to try again or to write directly, and the store's log shows the refusals. The same for the store: a token made after the next run looked would be a second valid one, which a later run reports as `otherWriteTokensInUse`. A call to Cloudflare is given up after two minutes and one to the store after thirty seconds, so the next run would have to begin within that time and overtake the first.
- **Two copies of a site's record.** The lock is the record's. Two runs from two record folders are not held apart by it; the second stops at the first one's token if that is at the store by then, and if both ask the store in the same moment, both get a token, which later runs report and do not mend.
- **A list of versions that is wrong in itself.** The step withdraws a cut-off run's token when Cloudflare's list shows the site's newest copies under their tags and no version of that run. A list that is cut at either end is caught by that; one that leaves out a version in the middle, or the newest for a moment, is not. Against such a list it has one more look, at the record: a copy that went up since and reads `carried` stops it. A copy that reads `not confirmed` does not, and that is every copy if Cloudflare's answers list no bindings.
- **A disk that does not keep what it was told to keep.** The record is forced to the disk before a write counts as done, and its folder after it where the system allows that. Where it does not, a note may be one step behind after a power cut: a note that says `minting` for a token that was in fact sent would have that token withdrawn by its label, though Cloudflare may hold it.
- **The record failing between Cloudflare's refusal and the withdrawal.** The step then withdraws nothing, says so beside Cloudflare's refusal, and leaves the note as it was for the next run. No test makes a write fail at that moment.

## The command line

```
publisher dry-run <folder> --settings <file> [--state <dir>] [--json] [--draft-for-preview]
publisher publish <folder> --settings <file> --state <dir> [--message <text>] [--draft-for-preview] --real
publisher preview <n>      --settings <file> --state <dir>
publisher live <n>         --settings <file> --state <dir> [--form-without-token] --real
publisher store-token      --settings <file> --state <dir> --store-url <address> [--store-site <file>] --real
publisher back [--to <n>]  --settings <file> --state <dir> --real
publisher list             --settings <file> --state <dir>
publisher status           --settings <file> --state <dir> --real
publisher verify <n> --url <address> --settings <file> --state <dir>
publisher export <n> <folder>        --settings <file> --state <dir>
```

`--state` names the record folder. The record holds every published file's bytes, and this repository is public: keep the record outside the checkout, or name it `.publisher-state`. The repository's ignore file leaves out a folder of that name wherever it lies, at the root and under a site's folder as well as here; a record under any other name inside the checkout would show up as new files.

A command that calls Cloudflare does nothing unless `--real` is said and the key's variable is set. Without the key it stops before anything is saved or sent.

`--api-base http://127.0.0.1:<port>/client/v4` takes the place of `--real`, for tests only: the calls go to a stand-in on this machine. No other address is taken.

`--draft-for-preview` puts a build that is a draft up to be looked at, and plans that in a dry run. Without it a draft is refused by both. `live` and `back` take no such flag: [A draft is never made live](#a-draft-is-never-made-live).

`--form-without-token` goes with `live` only, and is refused beside any other command: [Going live and going back without a token](#going-live-and-going-back-without-a-token).

`--store-url` and `--store-site` go with `store-token` only, and are refused beside any other command: no other command talks to the lead store. `store-token` also needs the variable `LEAD_STORE_ADMIN_TOKEN`: [The store's token without a person](#the-stores-token-without-a-person).

The same as a module:

```js
import { loadSettings, connectPublisher } from './src/index.js';

const settings = await loadSettings('site.settings.json');
const publisher = connectPublisher({ settings, stateDir: '/var/lib/publisher' });
const version = await publisher.publish('/path/to/build');
console.log(version.previewUrl);
await publisher.makeLive(version.version);
await publisher.takeBack();
```

The step that sets the store's token, as a module: `connectStoreToken({ settings, stateDir, storeUrl })` returns `{ run({ siteSettings }), noted() }`. `run` does the step and answers what the command prints; `noted` reads what the record holds of it.

`publish` and `planPublish` take `draftForPreview: true` for a draft that is wanted up to be looked at. A refusal that names a draft is a `DraftRefused` error; its `unknown` is true when the reason is a `build.json` that cannot be read. `readBuildJson`, `draftWordOf` and `carriesDraftStrip` are the readers behind it.

## The key

The key is read from the environment variable `CLOUDFLARE_API_TOKEN` at the moment of each call, and from nowhere else. It goes into one header of a request to Cloudflare's interface. It is never written to the record, a log line, an error or the dry run's output; the tests search all of those for it. The dry run and the commands that only read our record do not look at the variable at all.

A space or a line break at either end of the value, as a paste leaves it, is cut off before use. A value with a space or a line break inside it, or shorter than 16 characters, is refused before anything is sent, and the refusal does not repeat it. A key typed where none belongs, as a word of the command line or in a publish's message, is blanked from the refusal that repeats it, and from the message before it is saved or sent.

The module itself, not only the command line, sends the key to one of two places: Cloudflare's interface, `https://api.cloudflare.com` with no other port, or an address on this machine for the tests. Called from code with any other address, it sends nothing. A redirect is refused rather than followed.

Whatever Cloudflare answers is searched for the key before the module looks at it: every text in an answer, the names of fields included, and an error page that is not JSON before it is cut to length. The key is blanked as it is and in the usual encodings (base64, hexadecimal, percent-encoded), in capitals or small letters, and also cut short: any 16 or more of its characters in a row. So a key echoed back in an error's code, an id or an address reaches neither an error object nor the record. A shorter piece of it, or an echo in some other disguise, would not be caught. The search is one pass over the text, and takes no longer for a long key or token than for a short one.

Blanking changes a value, and some values of an answer must go on exactly as they came. Two rules keep the one from breaking the other:

- **The short-lived tokens of an upload are blanked from the text of a refusal, and from nothing else.** Cloudflare hands out an upload token with the file list and a completion token after the last file; each lasts an hour and opens nothing but that upload. A refusal that repeats the token its call carried (the upload token in the header of "upload files", the completion token in the body of "create a version") has it blanked. An answer that succeeds is not searched for them: it is where the next token is handed over, and two tokens of one kind begin alike, so blanking the one would cut the other. Neither token is ever written to the record or a log.
- **A value that must go on is never used with a piece missing.** The Worker's id and its own address, the upload token, the hashes of the files to send, the completion token, a version's id and addresses, and the id of the version that is live: if the key, or 16 characters of it, was found inside one of them and blanked, the run stops at that answer and says which value it was. Nothing of the answer is saved or sent on. A real key is 40 random characters and shares no such run with an id or a token; the stop is there for the case that it ever does, and for a placeholder that stands in the variable (see step 2 of [A first real run](#a-first-real-run)).
- **A value in the variable that is a piece of a call's address is refused before the first call.** The address of a call holds the account's id and the Worker's name, and Cloudflare's answers repeat both. If the value shares 16 characters in a row with either, every such answer would come back cut. The publisher says so and sends nothing, in place of stopping later, after a Worker was made and files went up.

Nothing in this repository sets the variable. The tests use a made-up string, new on every run.

## What a real run needs from the owner

1. **A Cloudflare API token, as narrow as it can be.** Cloudflare's pages, read on 4 December 2026, describe two kinds:
   - **A key for the whole account's Workers.** A custom token with the single account-level permission that the reference pages list as "Workers Scripts Write" (the dashboard's name is "Workers Scripts Edit"), for the one account, with an end date. The reference page of every call the publisher makes lists this permission. Cloudflare now calls it a legacy permission, replaced by roles, and says of it: "There is no deprecation date right now." **It reaches every Worker on the account:** it can change or replace any of them. With this key, the fence in [Which Worker a site may touch](#which-worker-a-site-may-touch) is all that stands between a site and the others.
   - **A key for chosen Workers only.** Since 15 September 2026 an account-owned token can be scoped to "Specified Workers" with a role. The role Editor "Can read, update, deploy, and rename existing Workers", and the reference pages list it for six of the publisher's calls: looking up the Worker and a version, creating a version, creating and listing deployments, and the addresses. Three things stand in its way. It "Cannot create or delete Workers": "Creating new Workers requires product-level `Admin` access." It cannot be made before the Worker is: "You cannot grant per-Worker access to a Worker that does not exist yet." And the reference page of the file-list call lists only "Workers Admin" and "Workers Scripts Write", no per-Worker role. **Nobody here has tried whether such a key can do the whole job.** A first trial settles it: step 8 of [A first real run](#a-first-real-run).
   - **What to use now:** the first kind, since it is the narrowest key that the pages bear out for every call. If the trial shows that the second kind registers a file list, each site can then have a key of its own that reaches no other Worker, and the account-wide key is needed only at the moment a Worker is created; or not at all, if the Worker is created by hand and the settings say `"adoptWorker": true`.
   - The ready-made template "Edit Cloudflare Workers" grants more than either: also Worker routes on zones, the key-value store, R2 storage, tail logs and reads of account and user details. Make a custom token instead.
   - One page maps the legacy permission to the role Editor for all Workers, which cannot create one, while the reference page of "Create Worker" accepts it. If creating is refused, the trial stops at "create the Worker" with nothing changed. And no page says in so many words that "Edit" in the dashboard and "Write" in the reference are one permission.
2. **The key placed where the process that runs the publisher gets it.** Either as the variable `CLOUDFLARE_API_TOKEN` in that process's environment; or held by a proxy that adds it to each request to `api.cloudflare.com`, as a mission's network secrets do. Not in a settings file, not on a command line, not in this repository. With a proxy, see step 2 of [A first real run](#a-first-real-run).
3. **The account's id**, in the settings. It is not a secret.
4. **A `workers.dev` subdomain on the account**, if versions are to have preview addresses. Without one, Cloudflare gives a version no address and `preview` says so.
5. **Their yes to each deploy.** `publish` creates things on the account (the Worker the first time, and a version each time) and puts a version on a public preview address. `live` and `back` change what visitors see. None of the three is run without that yes.
6. **For a site with a lead store: the store on the same account, and the site's write token set at Cloudflare** after the first publish. `store-token` does that with no person; it needs an address where the store's admin interface answers and the store's admin token, placed like the key of point 2 as the variable `LEAD_STORE_ADMIN_TOKEN` ([The store's token without a person](#the-stores-token-without-a-person)). By hand it is the step in [The first publish](#the-first-publish). The key of point 1 must also be able to set a secret of the site's Worker and to list its versions; the per-Worker role is untried for both. The key of point 1 must also be able to look up the store's Worker and to link a version to it; whether a key for chosen Workers can do either is not known.

## The calls, and the pages they were written from

All paths are under `https://api.cloudflare.com/client/v4/accounts/{account_id}`. `npm run dry-run` prints them in full for the sample.

| # | Call | What for | Token | Written from |
|---|---|---|---|---|
| 1 | `GET /workers/workers/{name}` | Before a first version: is a Worker of that name there? On every later run: is it still the one in the record, by its id? | key | API reference, Workers (beta), "Get Worker" |
| 2 | `POST /workers/workers` | Only when none is there: create it, with nothing live: `{name, subdomain: {enabled, previews_enabled}}` | key | API reference, Workers (beta), "Create Worker"; the Infrastructure as Code guide |
| 1a | `GET /workers/workers/{lead store}` | Only for a site with a lead store: is the store's Worker on the account? Before a build is saved, before a Worker is made for a version that names the store, and before any copy of such a version is sent; a store that was found is not looked up again in the same run. Looked at, never changed. | key | The same page as call 1 |
| 2a | `POST /workers/scripts/{name}/subdomain` | Only for a Worker taken up on purpose, or the site's own when the settings ask for another address: switch that address on | key | API reference, script subdomain |
| 3 | `POST /workers/scripts/{name}/assets-upload-session` | The whole file list: `{"manifest": {"/path": {"hash", "size"}}}`. Answers an upload token and the groups of files Cloudflare lacks. | key | Direct upload guide; API reference |
| 4 | `POST /workers/assets/upload?base64=true` | One request per group: a form, one field per file, named by its hash, the file as base64. The last one answers a completion token. | upload token | Direct upload guide; API reference |
| 5 | `POST /workers/workers/{name}/versions?deploy=false` | A version: the script as a module, `_headers` and `_redirects` as text modules, the completion token, the file settings. Answers the version's id and its addresses. For a site with a lead store, the bindings also name the link to the store (not for a draft) and ask for its token to be carried over; if Cloudflare refuses that with error 10057, call 3 and this call are made once more, without the token. If it takes the version, the bindings in its answer are read for the token, by name and type only. | key | API reference, Workers (beta), "Create Worker Version"; the Infrastructure as Code guide. The two lead store bindings: [not from the reference](#the-lead-store-bindings-and-what-they-were-written-from) |
| 6 | `POST /workers/scripts/{name}/deployments` | All traffic to one version: `{"strategy": "percentage", "versions": [{"percentage": 100, "version_id"}]}`. Going live and going back. | key | API reference, deployments; the rollbacks guide |
| 7 | `GET /workers/workers/{name}/versions/{id}` | Before a switch: does Cloudflare still have that version? | key | API reference, Workers (beta), "Get Version" |
| 8 | `GET /workers/scripts/{name}/deployments` | What is live? For `status`, for `back` with no number, and to settle a switch that was cut off. "The first deployment in the list is the latest deployment actively serving traffic." | key | API reference, deployments |
| 9 | `PATCH /workers/workers/{id}/versions/latest` | Only `store-token`: set one secret. `Content-Type: application/merge-patch+json`; the body is `{"env": {"LEAD_STORE_TOKEN": {"type": "secret_text", "text": "<the token>"}}, "annotations": {"workers/message", "workers/tag"}}`. A new version from the most recent upload with the secret added; nothing is deployed. The Worker is named by its id. | key | [Not from the reference](#the-lead-store-bindings-and-what-they-were-written-from): the code of Cloudflare's own tool, which sends this call with the Worker's name in the place of its id. That the id is taken there is assumed. |
| 10 | `GET /workers/workers/{id}/versions?page=&per_page=` | Only `store-token`, and only to settle a run that was cut off after the token was sent: is that run's version among the Worker's versions? Pages of 100 are asked for until one adds nothing, 20 pages at most. | key | [Not from the reference](#the-lead-store-bindings-and-what-they-were-written-from): the types of Cloudflare's SDK |

A call that may have arrived is never sent twice: creating a Worker, a version or a deployment, and setting a secret, get one try. The others are tried up to three times after a network error or a 502 to 504. A 429 is tried again for any call but the one that sets a secret: that one goes out once whatever comes back, so that the token is in one request and no more.

### The pages, and their dates

All on developers.cloudflare.com, read on 4 December 2026. The date is each page's own "last modified". The pages were read through a page fetcher that relays text in short quotes, by a helper that reported them; nobody on this task opened them in a browser.

| Page | Dated | Used for |
|---|---|---|
| /workers/static-assets/direct-upload/ | 2026-11-12 | The three phases, the hash sample, groups, the 201, both tokens' one-hour life |
| /workers/platform/infrastructure-as-code/ | 2026-11-19 | Cloudflare's own sequence: create Worker, create version, deployment; the "beta" note |
| /workers/static-assets/binding/ | 2026-11-30 | `run_worker_first`, the files binding, the handling values |
| /workers/static-assets/routing/worker-script/ | 2026-11-12 | Files first by default; script first for listed paths |
| /workers/static-assets/routing/advanced/html-handling/ | 2026-11-30 | The four `html_handling` values |
| /workers/static-assets/headers/ and /redirects/ | 2026-11-12, 2026-08-25 | Each rule file "will not itself be served as a static asset" |
| /workers/configuration/multipart-upload-metadata/ | 2026-11-11 | The stable upload's settings, for comparison |
| /workers/versions-and-deployments/ | 2026-11-28 | What a version holds; 30 days, the 100 most recent |
| /workers/versions-and-deployments/rollbacks/ | 2026-11-19 | What a rollback is, and what blocks one |
| /workers/versions-and-deployments/version-urls/ | 2026-11-19 | A version's own address |
| /workers/versions-and-deployments/deployment-management/ | 2026-11-12 | "the last 100 uploaded versions" |
| /workers/versions-and-deployments/gradual-deployments/ and /version-skew/ | 2026-11-30, 2026-11-12 | A switch takes "up to a few seconds"; a missing file goes to the script |
| /workers/platform/limits/ | 2026-11-25 | 25 MiB a file; 20,000 or 100,000 files; retention |
| /workers/configuration/routing/workers-dev/ | 2026-11-06 | Worker names; the `workers.dev` address |
| /workers/configuration/routing/custom-domains/ | 2026-11-12 | Only to know what this module leaves out |
| /fundamentals/api/reference/permissions/, /get-started/create-token/, /get-started/account-owned-tokens/, /reference/template/ | 2026-11-26, 2026-11-06, 2026-10-23, 2026-04-20 | The key for the whole account's Workers |
| /workers/authorization/ and /workers/authorization/workers/ | 2026-11-28, 2026-11-25 | Roles on chosen Workers; what Editor can and cannot do; the legacy permissions |
| /changelog/post/2026-09-15-granular-worker-permissions/ | 2026-09-15 | "You can now grant access to specific Workers and choose from four roles" |
| API reference: Workers (beta) create and get Worker, create and get version; scripts: assets upload session, assets upload, subdomain, deployments (create, list, get, delete), versions (create, list, get), script upload | no date printed | Paths, fields, and the permissions each call accepts |

Four reference pages came back cut off, so their ends were not read: "Create Worker Version" (beta) before its answer, "Upload Version" before its example, "Upload Worker" inside its settings, and the scripts overview. What the publisher needs from the first of these, the version's `id` and `urls`, was read from the version model on a neighbouring page.

### The lead store bindings, and what they were written from

Cloudflare's API reference was not read for the service link or the carried-over secret: its site could not be reached from where this was written, on 5 December 2026. Three things of Cloudflare's own stood in for it, and `src/lead-store-link.js` marks each line it rests on as read, with its source, or as assumed:

| Source | Used for |
|---|---|
| The types of Cloudflare's own SDK, generated from the same API description: npm package `cloudflare` 7.5.0, the beta Workers versions | The fields of a `service` binding ("service: Name of Worker to bind to") and of an `inherit` binding; that `version_id` "can be a version ID, or the literal "latest" to inherit from the most recently uploaded version, which may not be the deployed version"; "Reads omit secret values"; that inherit bindings are how a secret is meant to travel to a copied version |
| The code of Cloudflare's own command-line tool: npm package `wrangler` 4.171.0 | What `versions secret put` sends (a patch of the latest version with the one secret, nothing deployed); error 10222 for a Worker with no version; that `secret put` deploys at once; that the tool reads error 10057 for an inherit binding that failed |
| Cloudflare's documentation search, which returns pieces of a page: /workers/observability/errors/, /workers/configuration/secrets/ | "If an inherit binding cannot be resolved, the upload fails with error 10057", for the beta versions call when "The version does not exist" or "The version has no binding with the inherited name" |

The two calls of `store-token` were written from the same two sources, on 5 December 2026, and `src/cloudflare-client.js` marks each line as read or assumed:

| Source | Used for |
|---|---|
| The code of Cloudflare's own command-line tool, `wrangler` 4.171.0, "versions secret put" | The whole call that sets a secret: `PATCH .../workers/workers/{name}/versions/latest`, the content type `application/merge-patch+json`, the body with `env` and `annotations`, and that the tool reads error 10222 as "upload a version before modifying a secret". The tool reads nothing from the answer but the new version's id. |
| The types of Cloudflare's own SDK, `cloudflare` 7.5.0 | "In a patch, env entries merge one binding at a time"; that a request with both `env` and `bindings` fails with error 10021; the list of a Worker's versions in pages (`page`, `per_page`), each with its id, number and annotations; that a Worker is named in these paths by "ID or name", read for the calls that get and delete a version |

The calls to the lead store's admin interface were written from the store's own code in this repository, and are tried against that code in `test/store-token-whole-path.test.js`.

## Where the plan and the pages differ

The plan is `reports/plan.md` in the project's files, section 4 and step 2 of section 8. Its Cloudflare claims that this module rests on, checked one by one:

| The plan says | The pages say | What the module does |
|---|---|---|
| "three documented calls: list the files, upload them, attach them", the third being `PUT /workers/scripts/{name}` | The first two are as the plan has them. The third is wrong for this purpose: "The Script upload API creates a version and deploys it." Used as the plan lists it, every publish would be live at once, with no preview first. A version that is not live needs another call: "The Version upload API creates a version without deploying it." | Uses a call that creates a version without deploying it, and a separate one to deploy. |
| "I found no plain call for the way back, only the command-line tool and the dashboard" | There is no call named rollback: the deployment calls are list, create, get, delete. But the rollbacks guide says what one is: "A rollback creates a new deployment set to 100% of traffic for the selected version", and the call that creates a deployment has a `force` setting described with "rolling back to an older version". | Takes back with the same call as make live, naming the earlier version. The plan's fallback, uploading the earlier build again, is kept for when Cloudflare has deleted or refuses the version. No page says this in terms of the call itself, so a real run must prove it. |
| "built-in preview addresses" | They are now called Version URLs ("previously called preview URLs"). They exist only if the account has a `workers.dev` subdomain and the switch is on for the Worker; with no setting they follow the `workers.dev` switch, so a site with that off has none. The form is `<version-prefix>-<worker-name>.<subdomain>.workers.dev`, and no page says what the prefix is. They are public, as the plan says. | Switches version addresses on in so many words when it creates the Worker, and reads each address from Cloudflare's answer. It never builds one. |
| "rollback over the last 100 versions"; "Cloudflare may delete versions older than 30 days" | Borne out, more exactly: kept 30 days, then deleted unless among the 100 most recent or deployed; and "You can only deploy ... or roll back to the 100 most recent versions". | Keeps a copy of every build and sends it again when needed, as the plan asks. |
| "a script runs only for the paths we name" | Half right. The script runs first for the named paths. But with a script present, an address that matches no file also goes to it. | The stand-in hands such requests to the files. The real form function must do the same. |
| "500 Workers and 100,000 files a version on a paid account"; 25 MiB a file | Borne out. | Checks both before sending. |
| "a Cloudflare key that may only edit Workers" | One account-level permission covers every call, and reaches every Worker on the account. A key for chosen Workers exists since September 2026; the pages do not list it for one of the calls, and nobody here has tried it. The ready-made template is broader than both. | See [What a real run needs from the owner](#what-a-real-run-needs-from-the-owner). |

One more thing the plan does not mention. Cloudflare's own worked example of this sequence, in its Infrastructure as Code guide, uses the newer JSON calls under `/workers/workers`, and marks them: "This API is in beta. See the multipart/form-data API below for the stable API." Of the older one it says "The above API is recommended for direct management of versions and deployments". The module uses the beta calls for creating the Worker and the version, for two reasons: the documented answer carries the version's addresses, which the stable call's does not; and the stable call's reference page lists no field for the uploaded files, though two guides say it takes one. The deployment call is the stable one. If the beta calls change, the change is in one file, `src/cloudflare-client.js`, and in `versionBody` in `src/upload.js`.

Not checked here, since this module does not rest on them: the plan's claims about Pages, prices, Workers for Platforms, Cloudflare for SaaS, the MCP handler, Turnstile and email.

The pages disagree with themselves in three places. The guide says a file hash has 32 hexadecimal characters; its own example shows 26. The guide says the last upload answers 201; the reference lists only 200. The guide's example answer has `"errors": null`; the reference types it as a list. The client takes all of these.

## What only a real run can show

The fake is written from the pages (and, for the two calls of `store-token`, from the code of Cloudflare's tool and the types of its SDK), so it can only agree with them. The first list is what a first trial must settle, most dangerous first; the review of this module drew it up, and it is kept in its order. The lists after it hold every single assumption.

1. **That `deploy=false` is honoured.** If Cloudflare ignored it, every publish would be live at once, and the record would not know. Trial on a Worker with no domain, and run `status` straight after the first `publish`: it must report nothing live.
2. **The shape of the answer for a Worker, and that an id tells one Worker from another.** The publisher needs its `id`, and, to take one up on purpose, the two address switches as plain true or false. Either one missing stops the run. A first publish whose "create the Worker" answer had no id would stop with an empty Worker made, nothing live, and a change to make in the code. The fence also rests on a Worker made again under an old name getting a new id: step 9 below tries it.
3. **That the two tokens of an upload are what the pages call them, and that the second arrives whole.** The pages call both JWTs and show none. A publish that uploads at least one file and gets past "create a version" is the proof; nobody needs to look at a token. Before the second look of the review, the publisher cut the completion token whenever it began like the upload token, and every first publish would have stopped at that call.
4. **How the key reaches the calls.** If a proxy adds the key to every request to Cloudflare's interface, the upload call must still carry its upload token: a proxy that overwrites the header breaks every upload. Step 2 below has the settings a proxy needs.
5. **What the key can do.** Whether the account-wide key can create a Worker at all (one page maps it to a role that cannot), and whether a key for one Worker can register a file list. Step 8 below.
6. **That the older calls work on a Worker made by the newer one.** The file list, the addresses and the deployments use `/workers/scripts/{name}` on a Worker created through `/workers/workers`, with no script yet.
7. **The way back.** That a deployment naming an earlier version is accepted; and what Cloudflare answers for a version it has deleted. If that is not a 404, the look at the version stops the way back before our own copy can be sent again.
8. **A refusal on the switch.** The publisher treats a 400, 404, 409 or 422 as "send our copy again", once, after looking whether the Worker is still its own. A refusal for another reason with one of those codes would also send the copy again, and leave one unused version behind each time.
9. **The upload form and the hash.** A field named by the hash, the type on the part, the sample's hash rule. A mismatch fails closed.
10. **The version's answer.** That it carries `id` and a filled `urls`, and that the first address is the preview.
11. **Rule files.** That `_headers` and `_redirects` sent as text modules take effect, and are not also served as files. The fake stores them and never applies them.
12. **The site as served.** Bytes and types unchanged, the 404 page with status 404 through the script, the redirects behind `html_handling`, how script paths are matched.
13. **Timing.** A switch takes "up to a few seconds"; `verify` straight after may see the old version.
14. **Busy or failing answers.** 429, a server error, a page that is not JSON. The fake gives none unless a test injects one. And a 404 on the first look for a Worker that comes from something between the publisher and Cloudflare: the publisher would read it as "no Worker" and try to create one.
15. **Files of unfinished uploads.** Whether Cloudflare keeps them for the next try. The resume rests on it only for speed.

**The upload**
- That each file is a form field named by its hash, with the file's type on the part. The guide shows no form; this is read from its sample script.
- That the hash is what the guide's sample computes: SHA-256 over the file as base64 followed by its extension, cut to 32 characters. The prose names no method. Whether Cloudflare checks it at all is not stated.
- What an upload answers before the last group. The client treats any answer without a token as "more to send".
- Whether the Worker must exist before its file list is registered. The publisher creates it first, as Cloudflare's example does.
- How Cloudflare wants paths with other characters written. The publisher refuses such paths.

**The Worker and the version**
- What "no such Worker" and "no such version" look like. The client expects 404. Anything else stops the run with Cloudflare's own words; it does no harm.
- What creating a Worker answers when the name is taken. The publisher looks first and creates only when none is there; if another run creates one in between, Cloudflare's refusal stops this one.
- That a Worker made again under an old name gets a new id.
- The defaults of the two address switches and of `deploy`. The publisher states all three, so it does not depend on them.
- That the version's answer carries `urls`, filled, when version addresses are on, and what they look like.
- That a version made this way serves its files on its own address.
- That the beta calls still stand as documented.

**The lead store's link and token**

None of this was read in the API reference; see [what it was written from](#the-lead-store-bindings-and-what-they-were-written-from). A first real run of a site with a lead store settles it, and should end with an enquiry sent through the live form and found in the store.
- That the beta "create a version" call takes the `service` and the `inherit` binding as the SDK's types describe them.
- That an inherit binding with nothing to carry is refused with error 10057 and a 4xx status, and that the refused call creates nothing. Another code or status stops the publish with Cloudflare's own words and no version made. The other answer Cloudflare could give is to make the version and leave the binding out, with no refusal. The publisher is written for both: it reads the bindings that the answer lists, notes such a version as `not set`, and `live` stops at it. Both answers are tried against the fake, which can be told to give either.
- That the answer to "create a version" lists the new version's bindings, and lists a carried secret by its name with the type `secret_text`. The SDK's types have the bindings as part of a version, and say "Reads omit secret values"; that the creating call answers them too, and under which type, was not read anywhere. If the list is missing, or names the token as the `inherit` that was sent, the copy is `not confirmed` and `live` stops at it: a site with a lead store then cannot go live without `--form-without-token` until this reading is put right. The first real run of such a site shows it at step 3 of [The first publish](#the-first-publish): `"token": "carried"` in the answer of `live 1`, and an enquiry found in the store.
- Whether a refused "create a version" uses up the completion token. The publisher does not rest on it: it registers the file list again, which answers a token of its own. The fake picks "used up".
- That "latest" counts a version made by setting a secret, so that the next upload after `wrangler versions secret put` carries the secret.
- That `wrangler versions secret put` works on a Worker that this module made through the beta calls, with no project file of the tool's own beside it, and that the version it makes keeps the files and the link.
- What the call answers when the `service` names a Worker that is not on the account. The publisher looks first.
- Whether the key can link a version to another Worker, and look that Worker up. For the account-wide key nothing suggests otherwise. A key for the site's Worker alone (step 8 of the first real run) may be refused at either. Refused at the look, the publish stops before anything is saved or sent; refused at the link, it stops at "create a version", after the build was saved and its files went up, with no version made.
- That a link made this way reaches the store with no public address on the store, as a service binding is described.

**Setting the token with no person (`store-token`)**

Nothing of this has run on real Cloudflare, and its developer pages could not be reached from where this was written, so no page was read for it. The call that sets a secret is the one that Cloudflare's own tool sends, read from the tool's code. What Cloudflare answers to it, and everything about the list of versions beyond the SDK's types, is assumed; the fake answers as assumed, so the tests cannot show otherwise. For each, what a first real run must show:

- **That the call is taken for a Worker named by its id.** The tool names the Worker by its name; the SDK's types say "ID or name" for the calls that get and delete a version, and that was carried over to this one. A real run shows it at once: `store-token` either sets the secret or stops with Cloudflare's refusal, the token withdrawn and nothing changed. If the id is refused, the call has to name the Worker by name, and the moment between the look at the Worker and the call is then open as it is for the file list.
- **That the answer is the new version as a read gives it: a 2xx, an `id`, and the version's bindings, the secret among them by name with the type `secret_text` and no value.** The tool reads only the id. With no id in the answer the step stops with the token left valid, and the next run settles it from the list of versions. With no list of bindings in the answer (also when Cloudflare answers an `env` map in its place), or with the secret's name under a type other than `secret_text` or `plain_text`, the step goes on, keeps the token and says `"shownByCloudflare": false`; whether the secret is there is then for `live` to see. With a list of bindings that does not name the secret at all it does the same, and says so in its log: if real Cloudflare lists a version's bindings without its secrets, every run answers `"shownByCloudflare": false`, and `live` is what shows that the secret is there. If it is in fact not there, `live` stops, and nothing but the by-hand way is left ([Not built](#not-built)). The run shows it in the step's answer: `"token": "set", "shownByCloudflare": true`.
- **That nothing is deployed by it.** The tool's code and the SDK say so. A real run shows it with `status` straight after the step: what is live must be what was live before.
- **That the patch keeps every other binding of the latest version**, the files and the link among them ("env entries merge one binding at a time"), and that the secret's version counts as "latest" for the next upload. The run shows both at once: `live <n>` after the step answers `"token": "carried"`, and an enquiry sent through the live form is found in the store.
- **The status that comes with error 10222** (a Worker with no version). The step needs a 4xx other than 408 to know for certain that nothing was set; with any other status it leaves the token valid and says to run again. It refuses a site that was never published before any call, so a run meets this only when Cloudflare has cleared every version.
- **That the content type `application/merge-patch+json` is what the beta call wants** on a Worker made through the beta calls. The tool sends it. A refusal is a 4xx: the token is withdrawn, nothing is set.
- **That the key may patch a version and list versions.** For the account-wide key nothing suggests otherwise. The per-Worker role "Editor" is untried for both, as for everything else ([step 8](#a-first-real-run)).
- **The list of versions: that it holds every version of the Worker with its `annotations`, `workers/tag` among them, in pages of `page` and `per_page`, and that a page past the end is empty or repeats what came before.** The step asks for page after page until one adds nothing, so a Cloudflare that gives fewer a page than it was asked for is read to the end all the same; one whose pages never end stops the step after twenty, with the token left valid. The step reads the list only to settle a run that was cut off after its token was sent. It takes "this run's version is not there" from a list only if every entry has an id and a number, and the entry with the highest number is the record's own last copy under its tag; anything else stops the step with the token left valid. **Assumed, and the step rests on it: that a version made later has a higher `number`.** The types say only "the integer version number, starting from one". If the numbers do not grow so, the step stops where it should go on, or, worse, goes on where it should stop. Not covered: a list that ends with the record's own last copy and leaves the run's version out for longer than five minutes after the call, or for good, such as a Cloudflare that does not list versions made by setting a secret. Then a token that Cloudflare took would be withdrawn, the next upload would carry it, and the store would refuse the form's enquiries while the record said `carried`. A real run shows it by cutting a run on purpose: run the step once with the answer to the secret's call thrown away, then again, and it must say that Cloudflare had taken the token and keep it.
- **How long a version takes to appear in the list after the call that made it, and how long a call that got no answer can still land.** The step takes five minutes for both (`QUIET_MS`): Cloudflare's call is given up after two minutes on this side. Where the run's version is in the list, the step keeps the token at once; "not there" it takes from the list only after the five minutes.
- **The warning that stands from the token gate:** if real Cloudflare's answer to "create a version" lists no bindings, every copy reads as `not confirmed`, and `live` stops each time, whether or not the step set the token. The step does not change that reading and is no way past it. A site would then go live only with `--form-without-token` until the reading is put right; the form would keep enquiries all the same, since the token is there.

**The lead store's admin interface.** The calls were written from the store's code in this repository and are tried against that code. What a real run adds: the address it answers at, and whatever stands in front of it there ([Not built](#not-built)). An access page that answers in place of the store is read as "no answer that can be used": the step stops, and after the token was asked for it leaves a note that the next run settles.

**Going live and going back**
- That a deployment naming an earlier version is accepted as the way back, and what blocks it. The rollbacks guide lists blocks that do not apply to a site of files and one script. `--force` sends the documented `force=true` if one does.
- What Cloudflare answers for a version outside the 100 most recent.
- That the first deployment in the list is the one serving, when a switch has just been made. Settling a cut-off switch reads it.

**The site as visitors get it**
- Whether the bytes arrive unchanged. Settings on a zone can rewrite pages on the way out, which would make `verify` fail on a custom domain while the upload was right.
- The exact redirects behind each `html_handling` value. `verify` asks for each page at the address the setting implies and follows redirects.
- How Cloudflare matches `handlerPaths`. The pages give a star for deep matching and `!` for exceptions, and no more.
- Whether Cloudflare's bot check on `workers.dev` lets `verify` through. It sends a descriptive user agent, since the default ones of libraries may be refused.

### A first real run

On a throwaway Worker, with the owner's yes to each step that deploys. The account it runs on holds other Workers, all to be treated as live.

1. **The name, and the look before.** The trial site is `zz-aiws-trial-20261204`, as `site` in its settings; the Worker's name follows it. It matched nothing on the account when the account was read on 4 December 2026. Read the account's list of Workers again just before the trial, and its Pages projects, and stop if anything carries that name. Set `"workersDev": true`, so that there is an address to check before any domain exists. **Never adopt an existing Worker in a trial:** the settings carry no `adoptWorker`, and the publisher creates its own Worker.
2. **How the key reaches the calls.** If it is in the process's environment as `CLOUDFLARE_API_TOKEN`, nothing more is needed. If a proxy holds it and adds it to each request to `api.cloudflare.com`, two settings are needed, and neither has been tried: `NODE_USE_ENV_PROXY=1`, since Node's own fetch does not use the session's proxy without it (Node 22.21 or later); and the variable `CLOUDFLARE_API_TOKEN` set to a placeholder that is no key, such as the words `supplied-by-the-proxy`, since the publisher sends nothing while the variable is empty or shorter than 16 characters. The publisher treats whatever stands in the variable as the key and blanks it from answers, so the placeholder must not be a piece of the Worker's name, of the account's id or of anything else Cloudflare answers with. A piece of the name or of the id is refused before the first call. A piece of something else that an answer holds stops the run at that answer and says which value was cut; that may be after the Worker was made and files were sent. (A test here refuses any file of this module that sets the variable to something key-like, this read-me included.)
3. `dry-run`, and read the calls. Its last note says whether the build was read as a draft, and from what. A trial publishes a build that is none: for a draft the dry run prints no plan and stops.
4. `publish`. This is where most of the lists above are settled: the lookup's answer, the creation, the file list, the uploads, the version and its addresses. If the proxy overwrites the upload token, it stops at "upload files" with an empty Worker made and nothing live. Getting past "create a version" shows that the completion token arrived whole. Then `status`: nothing may be live yet, so its `cloudflareVersionId` must be empty.
5. Open the preview address.
6. `live 1`, then `verify 1 --url` with the `workers.dev` address that `live` printed.
7. Publish a changed folder, `live 2`, `back`, and `verify 1` again. That is step 2 of the plan, proven. Then `status`.
8. **The narrower key.** The trial Worker exists now, so a key can be limited to it: an account-owned token with the scope "Specified Workers", that one Worker, the role Editor. With that key in place of the first, publish a changed folder, then `live 3` and `back`. If "register the file list" goes through, a key for one Worker does every call but creating the Worker. If it is refused, nothing has changed, and the account-wide key stays the one that works.
9. **The id.** In the dashboard, delete the trial Worker and make an empty one by hand under the same name. Then run `status`: it must refuse, saying that the Worker's id differs. If it does not refuse, Cloudflare gave the new Worker the old id, and the fence needs another mark than the id before any site shares an account with other Workers.
10. Delete the trial Worker in the dashboard, and both keys at Cloudflare and wherever they were placed.

For a trial site with a lead store, `store-token` comes between steps 4 and 6: after `publish`, run it, then `status` (nothing may be live), then `live 1`, which must answer `"token": "carried"`; send an enquiry through the live form and find it in the store. Then the cut on purpose that the list above names. The token it makes is a real key to that site's part of the store: withdraw it at the store when the trial site is removed there.

## The local fake

`test/fake-cloudflare.js` is a real HTTP server on this machine that speaks the calls above, so the publisher's client talks to it as it would to Cloudflare. Where a page states a rule, the fake enforces it, and is stricter than Cloudflare may be: it refuses unknown fields, wrong hashes and sizes, files outside their group, tokens older than an hour, a completion token used twice or for another Worker, percentages that do not total 100. `test/fake.test.js` sends it what the pages rule out and expects each refusal.

It also plays Cloudflare's edge: `siteFetch()` answers a site's addresses from what was uploaded, running the uploaded script where the settings say so. The script gets in its `env` what its version's bindings say and nothing else: the files, a link to another Worker of the account, a secret.

A secret comes in through one call only, the one that `store-token` sends: a patch of the latest version with `env` and `annotations` and nothing else, of the content type that Cloudflare's tool sends. It makes what `wrangler versions secret put` makes: a new version from the latest one with the secret added, every other binding as it was, not live. "Create a version" still refuses a binding that holds a value, which the real call takes, since nothing that `publish`, `live` or `back` send may hold one. A test that plays a person setting a secret by hand uses the fake's own `setSecret()`, which makes the same version with no request. The fake alone holds a secret's text, and leaves it out of every answer.

`test/fake-lead-store.js` is the stand-in for the lead store in the tests of `store-token`: its admin interface as an HTTP server on this machine, and the address a site's form sends an enquiry to, behind the fake Cloudflare's service link. It was written from the store's code in this repository, with the store's own statuses and words, and keeps a token's hash as the store does. Of a new site's settings it checks the name and the address only; and where the store clears a withdrawn token after a while, and deletes a removed site's tokens, the stand-in keeps both in its list as withdrawn. The step rests on neither. One test, `store-token-whole-path.test.js`, uses the store's own code in its place.

Where the pages are silent the fake had to pick. Each pick is marked `UNDOCUMENTED` in its source, and each is in the lists above:

- the status and code of a refused key, a missing Worker, a missing version, a taken name;
- that it checks a file's hash and size at all;
- a bare answer, 200 with no result, to an upload that leaves files outstanding;
- that the Worker must exist before a file list is registered;
- both address switches default to on, the less safe answer, so that a publisher which forgot to say "off" would fail the tests;
- a Worker's id is new each time one is made, also under a name used before;
- the two tokens of an upload are in JWT form, with the same header and a payload that opens the same way, so that they begin alike for some 80 characters, as two tokens from one issuer do; the pages call both JWTs and show none;
- a version's address starts with the first eight characters of its id;
- a version outside the deployable window is refused with a 400;
- a refused inherit binding answers 400, in the words that Cloudflare's command-line tool looks for, and uses the completion token up, the harder answer for a caller that tries again; told to (`nothingToCarry('leave out')`), the fake gives the other answer in its place, a version made without the binding and a plain 200;
- the answer to "create a version" lists the version's bindings, a secret by name and type with no text;
- a link to a Worker that is not on the account is refused;
- for the call that sets a secret: the 400 that comes with error 10222, that another content type than the tool's is refused, that the answer is the new version with its bindings listed, a secret by name and type and never with its text, and that the Worker may be named by its id (as for every call of the beta kind in the fake);
- for the list of versions: newest first, 20 a page unless asked otherwise, an empty list for a page past the end;
- the redirects behind `html_handling`, and the glob matching of script paths.

The review found further places, not marked, where the fake and the client simply share an assumption; they are in the numbered list above. Two things the fake does not do at all: it stores `_headers` and `_redirects` and never applies them, and it never answers 429, a server error or a page that is not JSON unless a test puts one in. Making it do either would test only the fake's own guess.

## The tests

`npm test` runs 247 tests in seventeen files:

| File | What it holds |
|---|---|
| `round-trip.test.js` | A build goes up, a second replaces it, and the site comes back: every address answers with the same status, type and bytes as before, and as the files on disk. |
| `takeover.test.js` | Two sites with one Worker name: the second is refused, and the first one's live site, settings and versions are untouched. A lost record folder; a record copied under another site id. Adopting on purpose. A site's own second publish. A record held to its Worker and account, by every command. A Worker deleted and made again under the same name, also in the middle of a switch. Answers without an id, or without the address switches. The word to adopt left in the settings. |
| `cut-off.test.js` | A first publish cut before and after each of its seven requests; `live` cut before and after each of its three; `back` cut before and after each of its four; the same command run again after each cut, also with `status` or a publish in between, or as a command that names its version, and a plain `back` after that; `back --to` the version the record has as live; a lock left by a killed run. |
| `way-back.test.js` | The way back when Cloudflare has deleted the version, deleted its files too, or will not deploy it, compared with the files on disk and not only through `verify`; a damaged copy. |
| `upload.test.js` | The hash against the guide's sample, the order of calls, groups, the two tokens of an upload beginning alike and each reaching the next call whole, files Cloudflare has already, rule files, answers without a token, tokens that run out, what is and is not tried again. |
| `worker.test.js` | The Worker is created with nothing live; which addresses answer; the form script runs for its paths and for no file. |
| `key.test.js` | No key, a wrong key; a key pasted with a space or a line break; a value that cannot be a key; the key in no file, log, error or output, also when an answer echoes it; a value that must go on, with the key inside it; the tokens of an upload in a refusal, a page or a broken connection that repeats them, whole or in pieces; a long token; a value in the variable that is a piece of the Worker's name; the module sends the key to no other address; the dry run reads none. |
| `cli.test.js` | The dry run's output, also for a later publish, set beside what the real one then does; the guard words; up and back through the commands alone. |
| `build.test.js` | What a build folder and a settings file may hold; a record that was tampered with; where `export` may write. |
| `fake.test.js` | The fake refuses what the pages rule out, and gives a script what its version's bindings say. |
| `draft.test.js` | What counts as the draft strip in a page, read tag by tag, also in pages written oddly: comments that end early, a script inside a script's comment, `<noscript>`, `<svg>`; and pages in which a browser reads by other rules than plain HTML's, after `<math>`, `<frameset>`, or inside an `<svg>` or a `<select>` that holds other things, where both readings are followed. Nineteen of the twenty pages that must count were shown to Chromium 158, which builds the element in each, in one of them only with scripts off; the reading as it was missed eleven of the nineteen. The twentieth is for an older browser's rules and was shown to none. A draft refused by `publish` with nothing saved or sent; each sign alone, one page of four, and pages against a `build.json` that says no; a `build.json` that cannot be read, in ten forms, a link, a folder and an oversized file among them, and the way out the refusal names; a folder named through a link; the flag for a preview refused for a build that is no draft. A draft that went up to be looked at, and `live` and `back` refusing it with no call made, whatever else is said; a plain `back` that would arrive at a draft; a draft that was saved and never sent, for which no Worker is made; a draft that got no address. A record with no statement on a version: judged by our copy, let through unread on the way back to a version that was live, and said in plain words when the copy cannot be read. The same files as a draft and as a build to publish, and the digest of a build that is no draft worked out once more by hand. The dry run and the commands; `export`. A draft made live at Cloudflare by other hands, whole or as a share, as `status` reports it. Each stop was taken out in turn, sixty-four changes in all, and each time at least one of these tests failed. So was each part of the reading of drawings, formulas and `<select>`, fifteen changes more: thirteen made a test fail, and two made the reading so slow that the test of large pages did not end. |
| `lead-store-link.test.js` | What an upload names for a site with a lead store, and that a site without one is published as before: the same body, calls and digest. A first publish with no token to carry; `live` stopping, and going on when told; the token set at the fake and carried into the same copy, the next version and the way back; two sites on one store, each with its own token; the token in no call, answer, record file, log or output; a store that is not on the account; a Worker swapped while the token is asked for; which refusals count as "no token"; the settings; the dry run; the commands. With the link taken out of the upload, twelve of its sixteen tests fail. |
| `token-gate.test.js` | The four ways past the stop for a form without a token, each closed: `back --to` a version that was never live stops as `live` does, and a plain `back` does not; a live version sent again is not said to serve the token that only its newer copy carries; the way back goes on when Cloudflare cannot be asked for the token, when the answer to the question is lost, or when the lead store is gone, and still stops for a Worker that is not this site's and for a copy that went up before the failure; with the lead store gone, `live` makes no Worker and sends nothing, and a publish saves nothing and uses no number. A Cloudflare that leaves the token out without refusing, and a "yes" that does not show the token. A copy that an earlier publisher noted as carried on a bare yes. What the client hands on of a version's bindings. A switch that was cut off, as `list` and an unchanged publish tell it. The reason a version has no token, read from the record, and from what went up since when Cloudflare has just been asked. What `status` says of the copy that is served, and of a newer copy that is no better. A draft that is not sent again to pick the token up. Each mend was taken out in turn, twenty-eight changes in all, and each time at least one of these tests or of `lead-store-link.test.js` failed. Run against the source as it was before, all seventeen fail. Not each failure shows a fault of its own: several also read the words of a log line or a field that the source before lacks. |
| `store-token.test.js` | The step that sets a new site's token with no person. A new site from its first publish to a form that keeps an enquiry, with nothing set by hand: what the step asks of the store and of Cloudflare, call by call, what it leaves in the record, and `live` picking the token up. Run a second time; two runs at once, and a run beside a publish; the secret set and the `live` or the publish after it refused. A draft first published after the token is set, whose enquiry does not reach the store; a draft's copy that an earlier publisher sent up with the link; the step run while a draft is the newest upload. What it needs before it asks anybody anything. A token that somebody else made, before the step and beside the step's own; the step's own token withdrawn at the store; copies that the record has as carrying a token while the store has none in use; a copy that went up after the token was set and without it, and a version that names no lead store sent up after it; a newest version that names no lead store, of which the step does not say that `live` carries the token; the address of Cloudflare given as the store's, without the command line; a Worker made anew under the same name. |
| `store-token-halfway.test.js` | The step stopped at every place where it can stop, and the run after it: the store's answer with the token lost, with and without a token made; an answer that is no token; the store's refusal; Cloudflare's refusal, also when the token cannot be withdrawn, and for a Worker with no version; the call lost before it arrives; Cloudflare's answer lost, or a server error in its place; `live` run in between; a call that got no answer, to the store and to Cloudflare, for which the next run waits, and when the note of a sent token is dated; a server error from Cloudflare with no version made, after which the next run waits all the same; a gateway's answer in the store's place, after which it waits too; a list of versions without tags, a list that is cut short, a list whose newest version has lost the run's tag, a list with an entry that has no number, a list that does not fit the record, a store that cannot be asked; a note and a set token met at another store's address; a token withdrawn by hand meanwhile; an answer that lists no bindings, one that lists the secret under an unknown type, and one that lists them without the secret, each kept, and what the step says when the copy that `live` sends is answered in the same way; the secret taken out at Cloudflare afterwards, and what the step then says; Cloudflare busy (429), with the secret sent once; an answer that breaks off while it is read, and a yes that repeats the token where the version's id belongs; the run's version listed under its tag with an id that cannot be read; a Cloudflare that gives fewer versions a page than it is asked for; a note left open and the Worker gone since; the Worker replaced while a run waits. After each, at most one write token is valid at the store. The cases end with `live` and an enquiry kept, but for these: a Worker with no version, a Worker replaced or gone (no token valid, or the one that could not be settled and a line that says so), the secret taken out at Cloudflare (where `live` stops), and the one that looks at what a stop leaves at Cloudflare, where nothing is made live. |
| `store-token-cli.test.js` | The command: publish, `store-token`, `live` through the commands alone; a refusal that quotes the request back, with the token and both keys blanked; what it is refused for before anything is sent, the store's address and the admin token among it; its two flags refused beside every other command that takes flags. The calls to the store: where the admin token may go, and that it is never Cloudflare's interface or the address the run calls Cloudflare at, however that address is written; the mark of a store's address; one header, no redirect followed, what each answer is read as. The two calls to Cloudflare as they are sent, a list whose pages repeat, also with a version whose id cannot be read, and the fake's side of them. Two of its ten tests run the step and end with the search; in the others no token of the store's is sent anywhere (one sends a made-up secret through the call that sets it, and looks for it in what comes back). |
| `store-token-whole-path.test.js` | The same path on the real parts: a site that the generator built, with the real form function; the lead store's own code, behind the fake's link for the form and behind an address on this machine for the step; the commands alone. A run cut off at the store first, then the whole step, `live`, an enquiry as a browser sends it, found in the store's database; a draft that the generator built, published after that, whose enquiry is not; and the search for the two tokens that the store showed in everything printed, written and sent. It needs the repository around the module (the generator's libraries installed), and fails with a plain sentence without it. |

The tests of the step were tried against 68 changes to the source, one at a time, on a copy of the module: each change takes out one thing that the step, its calls or the draft's mend rest on, such as the note before a call that cannot be taken back, the site's lock, the one sending of the secret, the blanking of the token from an answer, the refusal of Cloudflare's address for the store, the wait for a call that may still be under way, the look at the list's newest version, or the link left out of a draft. After each, `store-token.test.js`, `store-token-halfway.test.js`, `store-token-cli.test.js` and `draft.test.js` were run. Each of the 68 fails at least one test. Three of them failed none at first, and a test was added for each: the store's client not being told where the run calls Cloudflare, the wait counted from when the store was asked and not from when the token was sent, and the site's own copy counted without its tag. Two things that the step does have no such trial: that the token is kept when Cloudflare's answer lists bindings without it, which a test holds directly, and that a failed write of the record does not hide Cloudflare's refusal, which no test reaches. The trials are not kept in the repository, and they say nothing of a fault that none of them resembles.

As the tests stood at the third commit: run against the first commit's source, with only the test folder exchanged, all 13 tests of `takeover.test.js` failed, and 21 of the 38 in `cut-off.test.js`. The 17 that passed there were 14 of the 15 on a first publish, which recovered before too, as the review's own cuts had shown, and three early cuts of `back`. Not each failure shows a fault of its own: these tests also count requests, and read a field of `status` that the first commit lacks. The faults of the first commit that they do show are the Worker taken over, the record left behind what is live after a switch whose answer was lost, `back` then reading that stale record, `back` going on when something else is live than the record says, and a lock that does not say how to clear it.

## After the review

A separate review looked at the first commit of this module and objected to one thing: the publisher took over any Worker of the settings' name, switched its preview addresses on, and `live` replaced what its visitors saw. What changed since:

| The review found | Now |
|---|---|
| The takeover | [Which Worker a site may touch](#which-worker-a-site-may-touch). Found while mending, and closed too: a Worker deleted and made again under the same name would have been written to by `back`. |
| A switch made, its answer lost: the record stayed behind what was live, and `back` read the stale record | [A switch that was cut off](#a-switch-that-was-cut-off). The mend also sees to it that a second `back` after a cut one does not go forward again. |
| A lock left by a killed run, with no word on how to clear it | The refusal says who held it and how to clear it. |
| A key pasted with a trailing space, echoed in an error's code, across the 200th character of an error page, in a successful answer, in base64 | [The key](#the-key). A key under 16 characters is refused, not hidden. |
| The rule "only Cloudflare or this machine" lived in the command line only | It is in the module's own sending. `--api-base` is in the help text. |
| A hard link, private-looking names, a rule file of any size, a file read whole before its size was checked, 100,001 files read before the refusal | [The build folder](#the-build-folder). |
| The script could be any readable file on the machine; `export` wrote where a tampered record said | The script must be a regular file in the settings file's folder. `export` checks the copy against its digest, keeps every path inside the target folder, and writes into a new or an empty folder only. |
| The read-me's key sentence, and the missing proxy steps | [What a real run needs from the owner](#what-a-real-run-needs-from-the-owner) and [A first real run](#a-first-real-run). |
| A test named "cut off" that cut nothing; a comparison of a record field with itself | `cut-off.test.js`; the way back is compared with the files on disk. |

All eight of the review's smaller mends are done.

Before this commit a second look, by a helper told to break the mend in a copy, found eight more things. Each is mended, with a test that fails without it:

- `back` made with its answer lost, then `status`, then `back` again: the site went forward again. The lock's own message sent a person down that path.
- The check "is it still the same Worker?" passed when an id was missing, in the answer or in the record.
- The dry run of a later publish left out a call that changes something: an address the settings newly ask for, switched on. It also planned a version for a build that a real publish would call unchanged.
- A script reached through a linked folder inside the settings file's folder, or under a second name, was accepted.
- `export` followed a link already lying in its target folder.
- A record folder copied under another site id brought its Worker along.
- A key typed as a word of the command line was repeated in the refusal; typed as a publish's message it was saved. A key echoed cut short, or in capitals, was shown.
- `list`, `preview` and `export` answered under settings that named another Worker, though the read-me said every command refuses; and taking up a Worker whose answer said nothing at all of its addresses went through, with the addresses noted as off.

What stays as it was, and why:

- **A Worker whose creation answer was lost is not taken up by itself.** The next run cannot know it is this site's. It stops and asks for `"adoptWorker": true`.
- **A version whose creation answer was lost stays at Cloudflare, unused.** The next run makes another. Finding the first would need a look through the list of versions, which `publish` does not take (the call is in the client since `store-token` came, read from the SDK's types only); an unused version does no harm and ages out.
- **A 400, 404, 409 or 422 on a switch still sends our copy again, once.** No page says which code a version outside the deployable window gets, so narrowing it blind could close the way back. The price is one unused version when the refusal had another reason. The first trial shows the codes.
- **A deleted version that Cloudflare answers with something other than 404 stops the way back.** It stops with Cloudflare's own words and changes nothing. Guessing more codes into "gone" would be the same blind narrowing the other way.
- **The rule files' own limits are left to Cloudflare**: 100 header rules, 2,100 redirects, line lengths. A file over them is refused there, with nothing live. Only their size is checked here.
- **A folder swapped while it is read.** A file swapped for a link between the listing and the read is now refused. A parent folder swapped for a link in that moment is not. It needs a program writing to the build beside the publisher.
- **`.well-known` and `_redirects`** stay powers of the build, and the list of private-looking names stays short. Both are said under [The build folder](#the-build-folder).
- **Builds made of hard links are refused**, though some tools make them to save room. Copy the folder first.
- **The fake still applies no rule file and gives no busy answer of its own**, as said above.
- **`live n` after a cut `live n` that `status` has settled makes the switch a second time.** It ends on the same version; Cloudflare gets one deployment more.
- **The dry run does not look at the lock.** It reads the record and writes nothing; a run in progress may change what it planned.

### The second look

The review looked at the mend, at the commit that ends in `4627941`. The fence held in every trial it made. It objected to one thing that the mend itself had brought in.

**The fault.** To keep the key out of the record, the mend blanked secrets out of every answer before the module read it, and counted the upload token of the call among them, down to any 16 characters in a row. The last upload answers with the completion token. Cloudflare's pages call both tokens JWTs, and two JWTs from one issuer begin alike. So the start of the completion token would have been blanked, "create a version" would have been sent a damaged one, and every publish that uploads a file, so every first one, would have stopped there, with an empty Worker and nothing live. The fake's two tokens had five characters in common, so no test saw it.

**The mend.** [The key](#the-key) has the two rules. An answer that succeeds is searched for the key only; the tokens of an upload are blanked from the text of a refusal and from nothing else. And a value that must go on is never used with a piece missing: the run stops at that answer and names the value. The fake now hands out tokens in JWT form that begin alike for some 80 characters, and a test publishes the sample through them and compares what each call carried with what the fake handed out.

**The same fault elsewhere.** Looked for: every value that an answer hands back and that a later call sends on, or that the record keeps to tell things apart by, against every list of secrets that anything is blanked with.

| Value | From the answer to | Goes on to | Now |
|---|---|---|---|
| The Worker's id | "look up the Worker", "create the Worker" | the record; compared at every later run | searched for the key only; a cut value stops the run |
| The upload token | "register the file list" | the header of each upload; with no file to send it is the completion token | the same |
| The hashes of the files to send | "register the file list" | the field names of the upload | the same |
| The completion token | the last "upload files" | the body of "create a version" | no longer searched for the upload token; the same |
| A version's id and addresses | "create a version" | the record; the look at a version; the switch; `preview` | the same |
| The live version's id | "read what is live" | compared with the record's | the same |
| The Worker's own address | "look up the Worker", "create the Worker" | the record; printed by `live` for a person to open | a cut value stops the run |
| A deployment's id | the switch | the record only; never sent on or compared | blanked if the key is in it, as before |

Blanking happens in three other places, none of which feeds a later call: the text of an error, a line of the log or of the command's output, and the message of a publish, which is blanked on purpose before it is saved and sent. The one list of secrets that held more than the key was the transport's, and it was the fault. What stays possible is a key, or a placeholder in its place, that shares 16 characters with one of the values above; the run then stops with a message that says so, where before it would have gone on with a damaged value.

**The smaller findings of the second look.**

| Finding | Now |
|---|---|
| A refusal of the switch sent our copy again without another look at the Worker | Mended: the Worker's id is compared again before any copy is sent again, and before the switch after it. See [Which Worker a site may touch](#which-worker-a-site-may-touch). |
| `back --to n` was refused as "the live one already" from the record alone | Mended: it reads what Cloudflare serves first. |
| A plain `back` after a recovered `back` answered "done" with exit 0, every time | Mended: "done" is the answer to the command run again, once. After that a plain `back` is refused with exit 1. |
| A refusal of "create a version" that repeats the completion token showed it | Mended, as part of the fault above. The upload token was blanked from the refusal of its own call before, too. |
| A test named "never switches an address off" sent no address call | Mended: it now adopts a Worker whose own address is on, and looks at what the call sent back. |
| `adoptWorker` is a standing word that names no Worker | Stays, with a warning on every run while the record holds a Worker. It could name one only by an id that a person would have to read off Cloudflare first, and no page read here says where the dashboard shows it. Refusing to run while the word is left in was weighed: it would stop a site's own publishes over a word that, with the record in place, does nothing. |
| The fence rests on Cloudflare giving a Worker made anew a new id, and always answering with an id | Stays. No page says either. A missing id stops the run; a re-used id would not be noticed. Step 9 of the first real run tries it. |
| A few seconds lie between the look at the Worker and the calls by name | Stays, narrowed as said in the first row. The calls for the file list, the addresses and the switch take the name only, so the look cannot be made part of them. |
| A 404 on the first look, from something other than Cloudflare, reads as "no Worker" | Stays. The creating call would then be tried; that Cloudflare refuses it for a name that is taken is expected, and on no page that was read. In the list for a first trial. |
| A cut-off switch is settled from one read of what is live | Stays. A switch that lands later than that read leaves the record behind; a plain `back` then stops and says to look with `status`. |
| A record written by the first commit holds no Worker id, and is refused without saying why | Stays. No such record exists outside test folders; the refusal says that the record holds no id. |
| The lock is not cleared by itself after a hard kill, and tells a live run by its process number | Stays. Clearing it without a person could let two runs write one record. |
| An echo of fewer than 16 characters of the key is shown | Stays. A shorter piece cannot be told from ordinary text. |
| Blanking by pieces is slow for a long token | Mended before this head: it was far worse than slow. See below. |
| Gaps in what a build folder may hold: names that differ only in case, a page beside a folder of its name, very long paths, private-looking names off the list, honest files the list refuses | Stay. Cloudflare decides the first three; the list of names is a net for carelessness, said under [The build folder](#the-build-folder). |

**A look of my own before this head.** Before the review's next look, a helper was set to break this change in a copy of it. In its trials the tokens reached the next call whole in every shape it gave them, the key showed nowhere, no token showed in the failure of the call that carried it, in a log or in the record, and no cut left the record apart from what was served. It found five things, none of which stopped a publish or showed the key. All are mended in the head commit:

| Found | Now |
|---|---|
| A Worker swapped just before the look at a version answers "no such version", as Cloudflare does for a version it deleted. Our copy was then sent with no look at the Worker first, the error said that nothing was changed, and the record took the stranger's copy for the site's own. Nothing went live. | The Worker is looked at before every re-send, whatever the reason for it. If it is swapped in the moment after that look, the copy that went astray is not counted in the record, and the error says where it went. |
| Blanking a piece of a token took time that grew with the cube of the token's length: some 25 seconds for 700 characters, minutes beyond that, with the lock held. The change had brought this to "create a version" as well. | One pass over the text. A token of twenty thousand characters is blanked in a few hundredths of a second. The search no longer builds a pattern from the secret, which a very long one would have made too large to use. |
| "Done" was answered twice when the command run again after a cut-off `back` named its version: once to it, and once more to a plain `back`. | The answer to the named command is noted too, and a plain `back` after it is refused. |
| The value in the variable, as a placeholder that is a piece of the Worker's name, stopped a publish only at "create a version", after the Worker was made and files were sent; and with version addresses off it did not stop at all, and the Worker's own address was saved and printed with a piece blanked. | Refused before the first call. The Worker's own address is one of the values that stop a run when cut. |
| Tests that passed for less than they said: a refusal that repeated a token was searched only for the token's opening; the stop at a cut completion token, and the blanking in a page or in the text of a broken connection, had no test; the test of the swap had a title that its own second half contradicted. Three statements of this read-me were wrong: on when the word to adopt is warned of, on the placeholder, and on which refusal had shown a token. | The tests look for every run of 16 characters of the token the call carried, in a refusal, a page and a broken connection, with the token whole, cut at either end, or only its opening or middle. Each new or changed test fails with its mend taken out. The statements are corrected. |

Not reached by that look: a cut and a swap in one run, a split of traffic between two versions, and two processes racing for the lock. One thing it saw stays as it is: a failure that repeats a token which its own call did not carry, such as the upload token in a refusal of "create a version", shows it. The transport blanks what the call carried and the key; the upload token opens nothing but that one upload, for an hour.

Run against the source of the commit the second look was made at, with only the test folder exchanged, 89 of 127 tests fail: every test that publishes a file stops at "create a version" with the fake's refusal "assets.jwt is not a completion token", as a real first publish would have. The 128th, on a long token, was left out of that run: with the old blanking it does not end within minutes. With the head's source and only the publisher's own file left as it was at that commit, 14 fail: the tests of the changes to the publisher. With only the stop at a cut value and the blanking of the completion token taken out of the head, three fail.

## Not in this module

- **Attaching a domain.** A live version is reachable at a custom domain attached to the Worker, or at its `workers.dev` address if that is on. With neither, "live" is true at Cloudflare and visible nowhere. Cloudflare documents `PUT /workers/domains` for the first, which needs the domain to be a zone on the same account.
- **Deleting** a Worker or old versions.
- **Gradual switches** between two versions. `status` reports one if someone made it by hand, as not in step.
- **Workers for Platforms**, the plan's later stage. The plan expects the same upload calls under another path; that was not read here.
- **The real form function.** `sample/lead-form.js` stores nothing and sends nothing, and `sample/lead-form-to-store.js` is a stand-in too. The real one, with the real lead store, is tried with this module in `test/published-lead.test.js` at the top of the repository: a site built by the generator goes up through this module's upload path to the fake, and then runs in Cloudflare's local runtime from what was uploaded.
- **Putting the lead store on the account, replacing a site's token**, and plain settings for the script. See [What it does not do](#what-it-does-not-do) and [Not built](#not-built).
