# Taste panels: details

The method, every number, the mend with its before and after, and the limits. The short report is [taste-panels.md](taste-panels.md).

## What I built

A test harness in `taste-panels/` on branch `claude/project-thread-kcb2n0` (from `017a58c`). It runs invented client panels end to end through the product's own parts, and reports rounds to approval and the match of every version to every person's hidden taste.

```
node taste-panels/bin/run.js [--panel <id>]... [--compare] [--picky] [--rounds <n>] [--out <folder>]
npm --prefix taste-panels test        # 20 tests: every panel end to end, the walls, the reckoning
```

It calls no model, spends nothing and asks no host (the browser only reads the round's files served on 127.0.0.1). Two runs give byte-for-byte the same results; a test holds that. All seven panels take about 15 seconds.

| Part | What it does |
|---|---|
| `src/taste.js` | A hidden taste in the core's own settings; `fit`, `matchOf`, `scoreOf` (1 to 5), deal-breakers (care 3 on a value they turn down caps the score at 2), the panel's blend, the ceiling, and the judge's reading of a build record |
| `src/words.js`, `src/writer.js` | A phrasebook (two phrasings a value, plain and oblique) and the person's answers to the brief's questions, or their pasted brief, written from their taste: vague at first for some, contradictory for some, "don't mind" for some |
| `src/reader.js` | A stand-in assistant: reads the answers with a lexicon of its own (it does not import the phrasebook), and offers at most six readings, each quoting three words or more |
| `src/oracle.js` | A perfect reader of the same words, as an upper bound (`--compare`) |
| `src/intake.js` | The brief by chat's own MCP tools: invites, interview, follow-ups, paste, playback, hand-in, the board |
| `src/eyes.js` | Chromium at 1280×800: measures page colour, strength of colour, heading face, case, weight, room, first screen, lists, alignment, corners and the home page's parts |
| `src/person.js` | A person on the review screen: scores, up to four marks, takes a set from another version, hands in; the decision-maker chooses the base, answers every line, sends or approves |
| `src/run.js` | The rounds: the review's build, the review store (on the lead store's stand-in database), the people through `/api/review`, the outcome through `review/next-round.js`, the next round |
| `src/report.js`, `bin/run.js` | The tables below |

The walls, held by `test/walls.test.js` from the modules' own imports: a person reads only their taste, their own words and the screen's list of ways (`review/src/vocab.js`), never a build record, a direction or the brief; the eyes read only the page; the reader never sees the phrasebook. The judge reads the build record (`buildSite` with the version named) and all hidden tastes, and nothing it reads reaches a person.

## The panels

All invented, on `example.com` addresses.

| Panel | People (decides first) | Brief by | What makes it hard |
|---|---|---|---|
| Larchmere Bakehouse, bakery and café | owner | chat | nothing: a control |
| Hallam & Voss, solicitors | partner; practice manager | paste; chat | they disagree on page colour, type and lists; the manager is vague and oblique |
| Brightwake, software for tradespeople | founder (weighs the others); designer; head of sales | chat; paste; chat | the designer wants a dark page with a care of 3; sales ticks "room" but likes dense pages, and would walk away over a figure-led first screen |
| Carrow Dental, dental practice | owner; hygienist; head receptionist; marketing lead | chat; chat; paste; chat | the hygienist doesn't mind most things; they differ on type, corners, lists and the first screen |
| Thornfield Gardens, garden designer | owner | chat | vague first, speaks in images, ticks a light, roomy page and describes darker, fuller ones |
| Sablehurst Architects | principal; associate | chat; chat | they agree, and both would walk away over the first screen: an agreed brief |
| Quayside Players, community theatre | chair (weighs the others); box office; artistic director | paste; paste; chat | they want different things on nearly every point |

## How a person decides

- **Score**: 1 + 4 × match, rounded; at most 2 with a deal-breaker. A score of 2 or less is a site they would turn down.
- **Marks**: on their favourite version, the asks that matter most to them, at most four: a part they never want dropped, a part they want high moved up, a setting one step along where the screen has a way, a set taken from another version where it suits them better, and otherwise words ("I would want a slab typeface") on the part it is about.
- **The decision-maker** accepts a line that brings the base nearer their taste, or one someone else asked for that costs them nothing (one who weighs the others accepts up to 3 points' cost). They approve at a score of 4 (5 with `--picky`), with nothing buildable accepted; the one who weighs the others also needs nobody below 3. They send a round back when they accepted something. At the last round they approve at 3.
- **Notes for a person** ("records") are accepted like any line, and change nothing: nobody acts on them.

## Results, after the mend (normal decision-makers)

Ceiling: the best blend any one setting at a time could give. Brief: the merged brief's own settings. Best offered: the best first-round version. Chosen: the version the decision-maker worked from. Final: approved, or where the flow stopped.

| Panel | People | Brief by | Versions | End | Rounds | Ceiling | Brief | Best offered | Chosen | Final | Turned down at the end |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Larchmere Bakehouse | 1 | chat | 3 | approved | 1 | 100% | 100% | 100% | 100% | 100% | nobody |
| Hallam & Voss | 2 | paste+chat | 3 | approved | 1 | 79% | 66% | 64% | 62% | 62% | nobody |
| Brightwake | 3 | chat+paste | 1 | next round refused | 1 | 83% | 69% | 69% | 69% | 69% | designer |
| Carrow Dental | 4 | chat+paste | 3 | approved | 1 | 89% | 76% | 78% | 76% | 76% | nobody |
| Thornfield Gardens | 1 | chat | 3 | approved | 2 | 100% | 77% | 77% | 77% | 92% | nobody |
| Sablehurst Architects | 2 | chat | 1 | approved | 1 | 100% | 99% | 92% | 92% | 92% | nobody |
| Quayside Players | 3 | paste+chat | 1 | approved | 1 | 83% | 74% | 74% | 74% | 74% | nobody |

Each person at the end: the bakery owner 100% (5); solicitors' partner 84% (4), manager 40% (3); software founder 81% (4), designer 51% (2, would turn it down), sales 75% (4); dentist owner 100% (5), hygienist 80% (4), receptionist 56% (3), marketing 68% (4); garden designer 92% (5); architects 93% and 91% (5, 5); theatre chair 95% (5), box office 43% (3), director 84% (4).

At the brief, two people of sixteen would already have turned it down (the solicitors' manager and the software firm's designer): their sides lost on the board or in the merge.

## The steps, averaged over the panels

| Step | Before the mend | After |
|---|---|---|
| Brief, against the best possible | −10 pts | −10 pts |
| … of which reading the words (against the perfect reader) | −2 pts | −2 pts |
| Versions offered, against the brief | −1 pt | −1 pt |
| Choice of the version to work from | −1 pt | −1 pt |
| Rounds of changes | +1 pt | +2 pts |
| Average final match | 79.2% | 80.6% |

Reading the words: the perfect reader changes the brief in two panels only: the software firm (69% → 74%) and the garden designer (77% → 88%), who speak in images the stand-in's lexicon misses. Every reading offered was agreed (28 of 28), because people describe only what they like; one person of sixteen (the receptionist, by paste) got no reading.

## Why the rounds are the weakest step

1. **Most asks have no way on the screen.** Before the mend 33 of 46 marks were "another way" and became notes; the screen's own ways step only the strength of colour, the room, the weight and size of headings and the number of pictures, move or drop a part, or take a whole set from another version. What people wanted most and could not ask for, in points of the final blend left unmet: the order of the home page 3.7 (a part they wanted is not on it, and the screen cannot add one), page colour 3.6, lists 2.7, corners 2.6, first screen 2.5.
2. **Taking a set from another version works in the first round only.** From round 2 the screen shows the new version and the one before it, so a typeface or colours from another direction can no longer be taken.
3. **Asks on a version nobody works from vanish.** Lines are made from marks on the chosen version only: 10 asks (two of the solicitors' manager's, eight of the dental practice's three non-deciders) never reached the decision-maker.
4. **One version, and a dead end.** Three panels got one version (the software firm, the architects, the theatre): everyone who spoke agreed on the first screen, or one person settled it. Sending such a round back stops in the review's next-round step ("the brief has a single direction, and the brief's format asks for two or more once a version has been chosen"): the software firm in the normal run, and the theatre too with a picky decision-maker.
5. **Pushing harder does not help.** With `--picky` (approve only at 5), before the mend the solicitors went six rounds at 62% and the garden designer six rounds at 82%.

By points, the brief loses more (10) than the rounds win back (1). But the brief's loss is mostly what people said and how their disagreements were settled, which the panels were made to contain; reading the words costs 2. The rounds are the step meant to win the rest back, and before the mend they won back one point in ten.

## The mend: a lighter or darker page, rounder or squarer corners

Small and safe: two ordered settings the build already makes, given ways on the screen like the strength of colour and the room.

- `review/src/vocab.js`: under Colour, "A lighter page" and "A darker page" step `/taste/colour/scheme` along light, mixed, dark; a new aspect Shape with "Rounder corners" and "Squarer corners" steps `/taste/shape/radius` along none, small, medium, pill.
- `review/src/lines.js`: where the brief's own colours fix the page's background, a page-colour step is a note for a person, not a change: the build would refuse a dark page on a light palette.
- `review/screen/screen.js`: the labels. `review/README.md`: the list of ways.
- `review/test/more-ways.test.js`: six tests (the ways exist; each is a one-step line; lighter and darker are alternatives; at the end of the values a note; a fixed palette a note; a locked page colour reopens).
- A locked setting still reopens as before; nothing else in the flow changed.

| | Before | After |
|---|---|---|
| Marks with no way on the screen | 33 of 46 | 21 of 44 |
| Lines the build makes | 6 of 31 | 11 of 29 |
| Garden designer, final | 82%, two rounds | 92%, two rounds |
| Garden designer, picky decision-maker | 82% after six rounds | 92% in two rounds |
| Solicitors, picky decision-maker | 62% after six rounds | 62% after six rounds |
| Average final match | 79.2% | 80.6% |

The solicitors don't move because the partner who decides wants ruled lists and another first screen, which the screen still cannot ask for, and declines the manager's asks, which pull away from the partner's taste.

## With the agreed-briefs change from another branch

I ran the same panels on `89180bc` (two versions when a brief's people agree on the look), without my mend, in a scratch copy. The software firm and the theatre then get two versions and no dead end: all seven panels reach approval. The software firm reaches 76% after six rounds (69% before), and its designer still turns it down; the theatre is approved at 74% in two rounds. The architects still get one version there, and approve it in round 1. This bears on that branch's review, not on this one.

## What the people saw, against what was built

160 of 170 readings agree. Misses: a first screen led by quotes or by figures seen as another kind (4 of 17 first screens), corners (3 of 17: the measured radius of a button and a box differ), a vivid colour seen as moderate (1), lists with the first entry large seen as cards (1), and a modern serif seen as a classic one (1). The modern serif is drawn in Charter, which most people would call classic; whether that face says "modern" is a designer's call, and I have not checked it with a person.

## My own faults, found and fixed before the numbers above

- A vague person never got concrete after the interview's follow-up, because the writer waited for a field the follow-up does not carry. Fixed: any follow-up to the sites question gets the concrete words. This moved the garden designer's brief from 68% to 77%.
- The judge and the people meant different things by "high on the page" (the judge counted half of the section list; the people counted the page, which carries a "working with us" part the list does not name). Both now count the first three parts.
- The perfect reader missed phrases inside longer sentences, and read less than the stand-in. Fixed: it finds each phrase in the sentence.
- The people now read the screen's ways from the review's own list, so a way added there is one they can use; before, the list was copied into the harness.

## Where the simulation is weaker than real people

- **Nobody acts on notes.** In real use a team member reads "I would want a slab typeface" and may change anything, also in the brief. Here notes change nothing, so the rounds look weaker than they would with a studio behind them. This is the limit most likely to change a decision.
- **Taste is ten settings and the home page's order.** No pictures, words, feelings about a name, or taste that shifts as people see more.
- **People are steady and simple.** They don't tire, change their minds, talk outside the screen, or misread a label; each marks only their favourite version, at most four marks a round; nobody declines a reading the assistant offers.
- **The words come from a phrasebook**, and the stand-in reads with a fixed lexicon. A real assistant reads loose words better and real people say things no phrasebook holds; the perfect reader shows the most there is to gain from the same words (2 points on average).
- **The eyes are measurements** with thresholds of mine, with the misses above.
- **Seven panels** are a small sample, and I wrote both the panels and the people.

## Checks run

One after another, with `SKIP_RUNTIME_TESTS=1`: `npm --prefix taste-panels test` (20 of 20 pass), `npm --prefix review test` (33 of 33, with the six new ones), and the root `npm test` (958: 955 pass, 3 skipped as before, none fail; it holds `test:all` to list the new part). I did not install or run Cloudflare's local runtime, and did not run the other parts' suites, which this change does not touch.

## Follow-up

The larger fix is a follow-up task, "Let the review screen change structure": ways for how lists are set out, the first screen's family, the heading typeface and adding a part to the home page; taking a set from a version of an earlier round; and showing the decision-maker the asks made on versions they didn't choose.
