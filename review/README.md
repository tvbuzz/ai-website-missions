# The review: a client's people choose a version

The generator makes several versions of a site. This is where the client's people compare them, say what to keep, change or drop, part by part, and where the one person the brief names to decide chooses a version or approves one. Everything they do is kept, and the next build reads the outcome: the chosen version and the changes accepted become the next round's drafts, or the approval becomes the brief's.

Nothing here is deployed. It is a Cloudflare Worker with a D1 database, in the lead store's pattern, tested on this machine against the lead store's stand-in for D1 (`lead-store/test/d1-standin.js`) and in Chromium.

```
npm run review                    # round 1 of the sample, as it stood before its directions were chosen -> dist/sample-review
npm run review:serve              # that round on this machine, with the store on the stand-in; prints each person's own link
node bin/review.js <site> [--out <folder>] [--as-of-round <n>] [--no-browser]
node bin/next-round.js <site> --outcome <file> [--write]
npm --prefix review test          # the store, the rounds of the sample, and the screen in a browser
```

## A round

| Round | What it shows | What can be chosen |
|---|---|---|
| 1 | Every direction of the brief, side by side | Any of them |
| 2 and after | The newest version of the chosen direction, beside the one before it | The newest only |

A version is a direction with the changes of the approval's rounds on it: round 1 that worked on `d1` makes `d1-r1`, round 2 makes `d1-r2`. The generator builds any of them (`--direction d1-r2`), and with no direction named it builds the approved version, else the newest (`core/theme/versions.js`). So every version ever shown can be built again from one brief, and the brief says what changed between any two, who asked and why. Its format is not touched: the approval's `rounds` and their `changes` were in it already.

Our tooling opens a round with the admin token, and may send an `Idempotency-Key` header (16 to 128 letters, digits, `-` or `_`). The same key again, for the same site and round number, finds the round it opened: if nobody has acted in it, its links and manage token are made anew and given in the answer (200, `again: true`), and the first answer's open nothing more; if someone has, the store refuses (409, `round_in_use`). A key used for another round is refused (409, `key_used`). The journey's conductor sends one, so that a tick that stopped after the store answered does not open a second round (`migrations/0003_open_key.sql`).

`node bin/review.js` builds a round's folder: each version as a draft, its pages changed only as the hand-over changes them (addresses that lead from file to file, the form switched off, no script that sends or keeps anything) plus the small script that lets a person point at a part. Beside it, `round.json`, the round as the store opens it, and `review.json`, what the build found. A brief that is approved builds no round; `--as-of-round <n>` builds an earlier round again, from the brief as it stood then, to look at it.

## What a person does, in ten minutes

1. Opens their own link. The screen shows the versions side by side at a desktop's width (scaled), one at a time on a phone.
2. Scores each version, 1 to 5, "if this were our site", with one line on what works and one on what would make them turn it down. They hand in only with every version scored.
3. Clicks any part of a page (the header, a section, an article's text, the footer) to mark it: **keep**, **change** or **drop**. A change says what it is about (words, layout, the first screen, lists, pictures, colour, type, the heading typeface, space, shape, something else) and, where the build can make it, which way (calmer colours, a darker page, higher on the page, more room, squarer corners, one strong sentence as the first screen, lists in ruled columns, a plain sans-serif for headings). On the home page, a part the version can show but doesn't yet (its brief's content has it) can be marked to be added, under the first screen or lower down. A comment is allowed, never needed.
4. Can take a whole set (all the colours, all the type, the shapes or the voice) from another version into one. Never a piece of a page: a page is built again from settings, never pasted together.
5. Hands in. Only then do they see what the others marked, so nobody anchors on the first loud voice. From then on their scores, marks and sets taken are kept as they gave them: the others and the decision-maker's answers rest on them, and a view they come to later counts in the next round. Until then they are theirs alone; the account holder does not see them either.

## What the decision-maker does

They mark and hand in like everyone, first. Then:

- They choose the version to work from. The store turns everyone's handed-in marks on it into one list. The same ask from several people is one line, with all their names. A line the build can make names its setting and goes one step (strength of colour from moderate to muted); a section left out or moved changes the order of the home page; a set taken from another version changes those settings; anything else (shorter words, a new picture) is a record for a person to make. Where a set taken whole holds settings the brief locked, those are a line of their own, which reopens them; the rest of the set is a line the build makes. Asks that pull one setting two ways are two lines, and only one can be accepted. A line says who marked that part "keep".

  How a version is put together changes one choice at a time, never by taking another version's structure whole: the kind of first screen and the way lists are set out are the version's own arrangement, drawn by the core's fixed blocks (`/arrangement/first_screen`, `/arrangement/lists`), and a part added goes into the order of the home page. A version keeps its identity: at most two of these three (its first screen, its lists, its home page's parts) may differ from its direction as first shown. A line that would make a third is a record for a person, two lines that together would make three are alternatives, and the outcome keeps any that would pass the limit for a person. A first screen the brief locked is reopened by another look, but not by its own look (a sentence alone, for a first screen agreed as one strong sentence).

  Asks made on a version the decision-maker did not choose reach them as lines on the one they chose, each saying where it was asked: a chosen value carries where it differs, a step where it moves the chosen version the same way, a part left out or moved where the chosen version has it, a part added where the chosen version can show it, and anything else as a record. A set taken into another version is asked of the chosen one too, unless it was taken from it. From the second round on, the other directions of the first look are shown too, marked as shown earlier: they cannot be chosen, but their colours, type, shapes or voice can still be taken.
- They answer each line: accept, decline, or after launch. A line that would change a setting the brief locked, or one the people settled between them, or break a must-have or a must-not, is accepted only as an agreement to reopen that point: it goes to the brief as a record, never made by the build, and the team takes it back to the brief, as the merge rules say.
- They send the accepted changes, which ends the round: the next drafts are built from them. Or they approve a version as it is.

**Approval** is the decision-maker's own act, from their own link. The button stays off until: they opened that version at a desktop's width and at a phone's; every must-have holds and every must-not is clear (the rules that need a browser are counted in one when the round is built, as the check counts them); every fact on the pages is confirmed; they ticked each rule only a person can check; and no change to that version is still accepted. The press carries the sentence it was shown with, with the version's number in it. Silence, a remark, another person's press, the end of a window and a payment approve nothing.

## Who may do what

Decided by the token alone, never by anything in a body or an address. No token is kept, only its SHA-256.

| Token | Who holds it | What it opens |
|---|---|---|
| A person's link (`rv_p_`) | One person, in one round | Their own marks, scores, views and hand-in. The decision-maker's also opens the round's decisions. |
| The round's manage token (`rv_m_`) | The account holder, or our tooling for them | The round and its history (a person's marks, scores and sets only once they have handed in), the outcome, a new link for anyone but the decision-maker (the old one stops at once; the new one marks but does not decide), and a new decision-maker once the one named has been silent for five working days, with a link that decides |
| The admin token | Our tooling, where `ADMIN_TOKEN_SHA256` is set | Opening a round. A store without it has no admin. |

**How a person gets in: a link of their own.** A link names one person in one round, and carries its token in the address's fragment (`#t=`), which a browser never sends to a server or in a referrer; the screen keeps it for that tab only and clears the address bar at once. A sign-in would be stronger and slower: a CEO who has to make an account to look at three pages does not look. The link can be replaced from the manage token if it goes astray, and every act records the opaque id of the link that made it, so an approval says which link pressed, as the brief's `approved_account` asks.

**The manage token never acts as the decision-maker.** It cannot give the decision-maker a new link. A link it gives anyone else in place of their own marks but cannot decide, nor be handed the decision. The one link it gets that decides is the one given when it names a new decision-maker under the five-day rule, and the outcome says so (`decision.link`: `opening` or `named`). Whoever sends the links at the opening still holds them on the way: a sign-in would close that, and is the owner's choice. Sending the links is not here: whoever sends them sends each to its own person.

## The team's rules, as the store keeps them

- **A stakeholder silent for five working days is passed over.** Working days are Monday to Friday, counted in UTC, from the moment the round opened; no holiday is known, so a round across one gives a day less. The decision waits for everyone else until then. A person who hands in later is in, marked late, and so is each line their marks make.
- **A decision-maker silent for five working days** (counted from their last act, or the round's opening) can be replaced by the account holder, and not before. The person named gets a new link, which decides; their old one stops. Until then only the decision-maker can hand the role on. The new one starts the list's answers and ticks again. Each move is kept in the outcome (`decision.moves`), and the next build follows them from the brief's decision-maker, checks the five days again, and names the one who decided as the brief's decision-maker.
- **A late view reopens a point only with the decision-maker.** Once the round is decided, every write is refused: "This round is decided. Your view counts in the next round." In the next round, a point the brief has settled reopens only as the decision-maker's agreement, as above.
- **What people type is outside text.** A comment is at most 600 characters, a score's line 200. Control characters are taken out and blanks of every width become one space. A character that shows as nothing or turns text around (format characters, the default-ignorable ones, the braille blank, private-use and unassigned code points, the line and paragraph separators) is refused, with a message, rather than mended. Nothing in the store or the screen reads it as markup: the screen sets every word a person typed as text.
- **Drafts only.** Every page in a round is a draft build: it carries the draft strip and "to confirm" on each unconfirmed fact, and its form is off.

## Where things are kept

One D1 database for every site's rounds (`migrations/0001_init.sql`): the round and its definition, its people, marks (one per person, version, page and part: the last one counts), scores, views, sets taken, the decision-maker's answers and ticks, and the history of every act as it came, so nothing a person did is lost when they change their mind. A round reads back in one batch; every statement binds the round its token names; a write is one batch, as one transaction: the change, its line in the history, and the round's count of acts (at most 6,000 a round, 600 marks a person).

## How the outcome reaches the next build

The store writes the outcome once, when the round is decided (`GET /v1/round/outcome` with the manage token, format `review-outcome/1`). `node bin/next-round.js <site> --outcome <file> --write` applies it to the brief:

- **Next round.** The version becomes the chosen direction and the accepted changes become the approval's next round, in the brief's own form `{ setting, from, to, what, asked_by, problem }`. A comment goes in `problem`, with the role of who wrote it. The changes to the order of the home page are worked out in turn: leaving out first, then moving. The version must build before anything is written: a change made on top of something else than what the person saw, or on a locked setting, stops there.
- **Approval.** The brief's approval takes the version, who approved, when, the two widths, the checks, the ticks, the sentence and the account of the link that pressed; the decision-maker's account is set from it where the brief had none.

It refuses an outcome of another brief, one already in, one decided on an older version, one not made by the brief's decision-maker or by a person the decision moved to as the rules allow, and one decided from a link the account holder gave in place of someone's own. Where the decision moved, the brief's decision-maker becomes the one who decided; the brief's format has no place for the move itself, which the outcome keeps. What was kept for after launch and what was declined stay in the outcome and the store; the brief's format has no place for them.

It also refuses, and writes nothing, where the brief it would write is one the brief's format does not take. One case is known: a brief with a single direction. The format asks for two or more once a version has been chosen or approved, so such a brief cannot take a round's outcome until the format allows it (`test/one-direction.test.js`). Before this refusal the brief was written, and no build could read it again. The merge gives a brief one direction only where its people agreed on so much that nothing they left free puts a second together differently enough: where they agreed on the first screen and left anything else that changes the structure free, as a restaurant's four people did, it gives two of one family, and the round shows both and takes a choice of either (`test/agreed-versions.test.js`).

## Not here yet

- **Deploying it.** `wrangler.example.jsonc` is a sketch, never tried against Cloudflare: the round's folder served as the Worker's assets, the database, and the admin secret. One deploy serves one round's folder; serving several rounds from one Worker needs the folder under the round's own path.
- **Sending the links,** and reminding anyone. Whoever sends them sends each person their own.
- **Holidays** in the count of working days, and a time zone other than UTC.
- **A comment pinned to a point inside a part,** like a word or a picture. A mark is on a whole part of a page: precise enough to act on, and fast to give.
- **Choosing another direction after round 1.** Round 2 onwards shows the chosen direction's versions only; going back to another direction is a reopening the team makes in the brief.
- **The browser rules** are counted when the round is built. Without Playwright they stay untested, and approval waits on them: the screen says so.
