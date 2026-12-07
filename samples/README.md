# The round of sample first screens: a client's people say what they like before anything is built

Clients often turn down a site that is right for them, over a look they could have named on day one: the type, the colours, the spacing, the pictures. So before any version is built, each of the client's people (one to four) sees small first screens drawn from the brief's directions and marks each one "Like" or "Not for us", with a reason if they have one. Their reactions are written into the brief, and decide which directions the generator builds and what those look like.

Nothing here is deployed. It is a Cloudflare Worker with a D1 database, in the review's pattern (`review/`), tested on this machine against the lead store's stand-in for D1 (`lead-store/test/d1-standin.js`) and in Chromium.

```
npm run samples                    # the sample's round, from its brief as it stood before the first look -> dist/sample-samples
npm run samples:serve              # that round on this machine, with the store on the stand-in; prints each person's own link
node bin/samples.js <site> [--out <folder>] [--before-first-look]
node bin/samples-apply.js <site> --record <file> [--write]
npm --prefix samples test          # the plan and the steering, the store, the samples, the screen in a browser, and the proof
```

## When

After the merge has settled every disagreement (the brief's status is `ready`) and proposed its directions, and before any version is shown: a brief with a direction chosen, or a round of the review, builds no round. `--before-first-look` builds one from the brief as it stood before the first look, for a brief that has moved on since, like the sample site's, which is approved. A brief holds one round: a second starts from a brief without one.

## What is shown

| Sample | What it is |
|---|---|
| Each direction as it stands | One each |
| A contrast of type | A direction with headings of the other family (serif against sans) |
| A contrast of colour | A direction with another page colour: light, dark, or a dark first screen on a light page |
| A contrast of spacing | A direction with more room, or less |
| A contrast of pictures | A direction whose first screen has a picture beside the words, or none |

A sample is the top of a home page: the draft strip, the header, the first screen and the section after it, cut from the generator's own draft of the home page. So it holds only what the brief and the site's own words hold, with every fact that waits marked "to confirm", and nothing is drawn for it alone. A direction with one thing changed is built as the generator builds a version of a direction: the direction with a change on top (`core/theme/versions.js`).

A contrast takes, where it can, a value another direction already has (someone's look asked for it), else the far end of that setting. It never changes a setting the brief locks: a brief that locks its headings gets no contrast of type. The contrasts go round the directions, so that, with three, each is tried against one change. One the theme cannot draw (text without enough contrast, a palette that does not fit a dark page) is not shown, and neither is one that looks no different in a first screen: the build says which, and why. A contrast of pictures never takes a first screen another direction has, since two directions always differ there.

The samples carry letters, mixed by the brief so that the first is not always the brief's favourite, and the same in every person's screen and every report. A person sees a sample's letter and its look, never the direction it came from or what it changed: they react to what they see.

## What a person does, in five minutes

1. Opens their own link. The screen shows every sample, two or three across at a desktop, one under another on a phone. A sample is drawn at a desktop's width and scaled; it runs nothing and cannot be clicked into, and opens full size in a tab of its own.
2. Marks each one "Like" or "Not for us", and says why in a few words (200 letters) if they can. They change their mind as often as they like until they hand in.
3. Hands in, once every sample is marked. Their reactions are then kept as they gave them, and they see what everyone else who has handed in thought, and each sample where people disagree.

## Who may do what

The token alone decides, never anything in a body or an address. No token is kept, only its SHA-256, and a person's link travels in the address's fragment, which a browser never sends to a server.

| Token | What it can do |
|---|---|
| A person's link (`fs_p_`) | Their own reactions in one round, and their hand-in |
| The round's manage token (`fs_m_`) | Read the round; close it once the window has passed; read the closed round's record. It never reacts as anyone, and sees nobody's reactions before they hand in |
| The admin token | Open a round, where `ADMIN_TOKEN_SHA256` is set |

No link is given twice: a person who lost theirs is passed over when the window ends, and the round goes on without them. So nobody but the person reacts as them.

## The rules, as the store and the steering keep them

- The round closes by itself when the last person hands in. A person who has handed in nothing five working days after it opened (Monday to Friday, in UTC) is passed over: the account holder can then close the round without them, and nothing of theirs counts. Until it is closed they may still hand in, and count, marked late.
- Every person counts the same. The decision-maker decides at the first look, not here.
- A direction is set aside when nobody liked any of its samples (as it stands, or with one thing changed) and somebody disliked it as it stands. A direction one person liked stays, however many disliked it.
- A sample with one thing changed changes its direction when more people liked it than liked the direction as it stands (likes less dislikes, each against the other), and at least one person liked it. A tie changes nothing. The change is made only while the direction can still be drawn and still looks like a different site from every other direction built; else it is held, with why.
- Every sample one person liked and another disliked is a disagreement, by name, shown on the screen after hand-in and kept in the brief.
- Nobody liked anything: nothing is set aside and nothing changes, and the outcome says so (`none_liked`), because the brief's reading of taste then needs another look before any direction is built. The team decides what that look is.

## How the outcome reaches the generator

The closed round's record is read from the store with the manage token (`GET /v1/samples/outcome`) and handed to `node bin/samples-apply.js <site> --record <file>`, which says what it would change, and changes `brief.json` with `--write`. It writes the round into the brief once, as `sample_round`, just after the directions: what was shown, who reacted and how, every counted reaction with its reason, and the outcome. A change a sample showed is made in its direction's settings, with a line in the direction's `takes_from` for each person who liked it. It refuses a record of another brief, one whose directions have changed since the samples were drawn (the record carries a digest of each), a brief past the samples, and a brief that would not build.

The generator reads one thing of it (`directionsBuilt`, in `core/theme/samples.js`): which directions are still in. The review's first round shows those, the hand-over builds those, and both number them among themselves. A direction set aside stays in the brief, with why, and is still built when it is named.

## Where things are kept

One D1 database (`migrations/`): rounds, people, reactions and a history of every act. A reason is a person's own words: bounded, cleaned (the review's cleaning, `review/src/vocab.js`), refused where it holds a character that shows as nothing, and never read as markup. It is kept in the brief, and never printed on a page of the site.

## Not here yet

- No deploy: `wrangler.example.jsonc` is a sketch, never tried against Cloudflare.
- Nothing sends a person their link: the account holder does.
- A lost link cannot be replaced: that person is passed over.
- A round that nobody liked anything in changes nothing, and nothing yet proposes the next look.
