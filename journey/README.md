# The journey: one client from sign-up to a live site

Each part of the product works alone. This module carries one client through all of them,
handing each part's record to the next, with nobody typing a command in between:

```
sign-up (signup/)              the client pays the setup fee; an account with an empty site
   │  1. the paid account opens its brief; the account holder decides the design
brief by chat (brief-chat/)    the client's own assistant takes the brief
   │  2. a ready brief and the studio's words become a site folder, and round 1 of the review
the review (review/)           the client's people compare versions; the decision-maker sends changes or approves
   │  3. each outcome goes into the brief: a next round opens, or the approved site goes on
site control (mcp-server/)     the site is seeded and made live through the go-live module (publisher/)
   │  4. going live starts the monthly fee, in sign-up
the client                     changes the site by talking to their assistant, through site control
```

Nothing here is deployed, and nothing calls Stripe, Cloudflare or a mail service: the
test runs every outside service as a stand-in on one machine.

## How it runs

`src/conductor.js` makes a conductor with `tick()`, which does whatever is due for every
client and stops where a client waits on a person (their brief, the studio's words, the
review). It is meant to run on a timer, like sign-up's own every five minutes. Each client
has one record in the conductor's data folder: where they are, what each part gave back,
and the history of each step. Every step is written down before the next begins and is safe
to run again, so a tick that stops half-way is finished by the next. One client's fault is
written into their record and stops only that client. Each mail is written into the record in
the same save as the step that makes it, and taken out once it went, so a code or a link that
exists nowhere else is not lost to a mail service that failed. One tick runs at a time.

```
npm test        # three tests, about fifteen seconds: the whole journey, the same with Stripe down at
                # going live, and the same with the mail service down at the first tick
```

## What was chosen at each seam

1. **Sign-up to the brief.** Sign-up now lists the paid sites that no work has started on
   (`sitesToStart`) and marks one started (`siteStarted`), so the account page says
   "In progress". The brief is opened with the company's name, and the account holder as
   its decision-maker, by the job "Account holder": they are the one person known at that
   moment. The interview asks their real job, and they can invite colleagues from the chat.
   The code for the brief goes to the address that paid. Sign-up lists no account that has
   ended, is set to end, or whose subscription it last read as anything but waiting or running,
   nor one whose money went back (a refund, or a payment the bank disputes) while a person has
   not closed the note about it: closing it is the word that work starts.
2. **The brief to the versions.** A brief that is `ready` waits for the studio's words: the
   pages' text is still a writer's work, given to the conductor as a function (`words`)
   that answers null until they are written. With both, the site folder is written by the
   brief interview's own `writeSite`, moved from its tests to `brief-chat/src/site-folder.js`
   (its menu leads to each page the words mark for it, the articles' listing, About and Contact),
   and round 1 of the review is built with the review's own `buildReview` and opened in the
   review store with the admin token. The round's key is written in the record before the
   store is asked, and sent as `Idempotency-Key`: a tick that stopped after the store opened a
   round, and before its answer was kept, gets the same round at the next tick, with new links
   (the lost answer's open nothing), not a second one.
3. **The review to the brief.** Every person's link goes to the account holder, who hands
   each to its person: the brief holds jobs, not addresses. The round's manage token stays
   in the conductor's record and is never mailed. A decided round's outcome is read with that
   token and applied with the review's own `applyOutcome`. Changes open the next round; only
   an approval goes on.
4. **The approved site to live, and the fee.** Site control's ids are lower-case letters,
   digits and hyphens, and sign-up's are not, so each is derived from sign-up's by a hash:
   the same client always lands on the same site. The site is seeded into site control
   with the address that paid as its sign-in address (where that address is already a
   site-control account's, the site goes under that account, and the client signs in once and
   picks the site; an ended account with it stops the step for a person), and made live with site control's own
   first-publish step, through the go-live module. Right after, sign-up's `wentLive` starts the
   monthly fee. If Stripe does not answer, the site is live all the same and sign-up's own
   timer starts the fee, as it already did for any live site whose fee has not started; the
   conductor also asks again at each tick until sign-up gives a settled answer. Asking twice
   starts the fee once: sign-up asks Stripe first, with an idempotency key. The live mail says
   the fee starts only when sign-up says it runs.
5. **Live, and may the client still change it?** At each tick, for a live site, the conductor
   asks sign-up's `standingOf`. When it says the client may no longer edit (payments finally
   failed), the conductor pauses the site's changes in site control (`server.holds`, see
   `mcp-server/src/holds.js`); when it says they may again (the payment was settled), it
   lifts the pause. Site control's tools that change, build or publish then refuse with the
   reason, the reading tools answer, and the live site stays up as it is. Site control keeps
   the pause in its own database rather than asking sign-up at each call: the conductor holds
   both and the tie between their ids, and the client's tools answer the same whether or not
   sign-up can be reached. The cost is up to one tick of delay either way.

## A client's old site

When the brief names the client's present site (`company.current_site`, by chat or in a pasted
brief), and the host gives `oldSite: { read, keep }`, the conductor reads it once (the old-site
module's reader; the reading is kept in its data folder, so a later tick does not read it
again), folds what it says into the site folder and maps every old address to a permanent
redirect (old-site/README.md, "Into a client's own site"), before round 1. The round-1 mail
says so. Round 1 lists each fact with the page it came from; the answers go into the brief.
Before the approved site goes live its redirects are mapped again and checked; a wrong one
stops going live, for a person. A site that cannot be read is passed over, and the round-1
mail says so.

Once the site is live, the conductor routes its host names to it: the new site's own (its
origin, from the studio's words), with and without "www.", with nobody asked. The old site's
hosts are another matter: they come from the address the client typed and from wherever that
address redirected, which can be anybody's domain, another client's included, and routing a
host to a site takes it from its real owner. So each old host that is not the new site's own
is a question for the decision-maker in round 1, beside the facts ("… are our own web address,
and may lead to the new site": confirm or drop), and is routed only once confirmed there, or
once a person of the team confirms it in the go-live record (`conductor.confirmHosts(site,
hosts, { by })`). The answers are kept on the client's record (`host_answers`); the record's
`hosts.waiting` lists the old hosts nobody has answered yet.

One of the hosts routed is canonical: the host of the new site's origin, the address its pages
name (with no origin, the host the old site itself answered on, once a person confirmed it as the
client's own). Every other host sends each request on, with a 301, to the same path there, by a
redirect rule in its zone, and the canonical host sends an old path on to its new page; so an old
"www" address takes two hops and lands on its page (publisher/README.md, "Host names"). A host
nobody confirmed, or one that our records give to another site, is never canonical, so nothing is
sent on to it. The record keeps the hosts, the canonical one and the redirects, and the live mail
names them.

Whatever anyone confirmed, a host that our records give to another client's site is never routed
to this one (`src/hosts.js`): a host routed to another site, another client's own host (their
origin and its twin), or, against a confirmation here, a host a person confirmed for another
client. Names are compared lower-cased and with no final dot, and a host that sits inside such a
name (blog.x.example in x.example) or above it (x.example over shop.x.example) is held the same
way: it is in that client's zone, or holds it. Such a host is listed in the record's `hosts.held`,
with the other site, for a person to
settle; the rest are routed. Site control checks the same against its own entries before it
asks Cloudflare (`mcp-server/src/golive.js`, `attachHosts`). A refusal (the domain is not on the
Cloudflare account, another Worker holds it, another site's entry holds it, another redirect rule
already answers on a host) is written into the record and asked again at the next tick; the site
stays live on its own address meanwhile.

A confirmation is a claim, so a confirmed host is routed only once the client has proved that the
domain is theirs: they add a TXT record at its DNS, named `_site-proof.<their domain>` and holding
`site-proof=` and a token of their site's own (`host_proof_token` on the record, 32 random hex
digits, made once). The conductor looks it up at each tick (`resolveTxt`, node's resolver unless
the host gives another; the tests give a stand-in and ask no network), and routes the host and its
twin once the record is there with that exact value. Until then the record's `hosts.unproven`
lists each host with the record to add (and a lookup that failed, if one did). The client is asked
once for each host, by mail, as soon as it is confirmed and not held: one step, what to add and
where. `confirmHosts` answers the same records (`proofs`), for the team to pass on in their own
words. A proof once seen for the site's token stands (the client may add the record at their old
DNS provider, before the domain moves to our account, where the record may not follow), and a
host routed before stays routed and in the record, also after a later attach fails. Another
client's token at the same name proves nothing for this site; two clients who confirm and prove
one domain at the same tick are two equal claims, held from both.

What the proof does not settle: Cloudflare attaches a custom domain only in a zone on our own
account, and once a domain's zone is there, its DNS records are written in our account, not by the
client. For such a domain the record can only be added by someone with access to our account, so
the check then rests on that person, as a confirmation did; but no client can pass it alone.

Two sites asking for one host at the same moment end with one: site control claims each host for
the site in its database (`host_claims`, one row a host) before it asks Cloudflare, so one claim
goes in and the other site is refused by name, whichever server each act runs on. After a failed
attach, the claims on hosts that Cloudflare does not route to the site are given up; a site's
claims on hosts it no longer asks for go at its next attach.

`test/old-site.test.js` walks one invented client through all of it; `test/own-hosts.test.js`
has two clients on one account, the first one's old site redirecting to the second's domain, a
domain on the account that no record names (unrouted without the proof record, routed with it),
and two clients proving one domain; `../mcp-server/test/host-claims.test.js` runs the race on two
servers over one database.

## What it does not do yet

- **Mail.** Every mail to the client goes through a function the host gives; no mail service
  is chosen. Sign-up has its own stand-in mailer, and site control its own.
- **The site's words.** Nothing writes them from the brief; the studio does.
- **The client's own photos.** The site folder has none. Their logo comes through the brief
  (`send_logo`); without one the site shows its name with a mark drawn from it.
- **Several people on the brief.** The test has one. Nothing in the seams assumes one, but
  only one was run.
- **Hosting the conductor.** It runs in one process here, beside stand-ins of every part.
- **Money that goes back after work has started.** A refund or a dispute then only writes a
  note in sign-up: the brief, the review and going live go on. Whether they should is the
  owner's rule.
- **Taking a site down.** Thirty days after payments finally fail, sign-up's `standingOf`
  says the site should be down; nothing takes it down yet.
