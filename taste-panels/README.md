# Taste panels

Invented clients with a hidden taste, run end to end through the brief and the review, to see how close the approved site comes to what each person wanted and never said in so many words.

```
node taste-panels/bin/run.js                 # every panel; prints the tables below
node taste-panels/bin/run.js --compare       # also with a perfect reader of the people's words
node taste-panels/bin/run.js --picky         # decision-makers approve only a site they would score 5
node taste-panels/bin/run.js --panel thornfield --rounds 4 --out <folder>   # results.json and report.md
node taste-panels/bin/run.js --layout words  # a layout line judged from its words alone (or: foresight)
node taste-panels/bin/run.js --scope layout  # that for every layout line, not only first screens and lists
npm --prefix taste-panels test               # every panel once, the walls, the reckoning
```

It calls no model, spends nothing and asks no host: the browser that plays the people's eyes reads only the round's own files, served on this machine. The same code gives the same numbers every time (a test holds it to that). A run of all seven panels takes about a minute and a half, as the drawings are built; with `--layout foresight` or `words`, which build none, under a minute.

## What a panel is

A panel is one invented business and one to four invented people (`panels/`). Each person has a hidden taste in the core's own design settings (page colour, strength of colour, heading typeface, capitals, weight, room on a screen, first screen, how lists are set out, where the words stand, corners, and parts of the home page they want high or never): for each, what they like, what they could live with, what they would turn down, and how much it matters (1 to 3; 3 on a value they turn down is a deal-breaker). Some people are vague at first, some speak in images rather than design words, some tick a quick choice the other way from the sites they describe, some don't mind most things.

| Panel | People | Brief by |
|---|---|---|
| A bakery and café | one | chat |
| Solicitors | two who disagree | paste (the partner who decides), chat |
| Software for tradespeople | three who partly disagree; the founder decides with the others in mind | chat, paste |
| A dental practice | four, one who doesn't mind most things | chat, paste |
| A garden designer | one, hard to read | chat |
| Architects | two who agree, and would walk away over the first screen | chat |
| A community theatre | three who disagree on nearly everything | paste, paste, chat |

## The run

1. **The brief.** Each person, in a conversation of their own, answers the brief's questions through the brief by chat's own tools (`brief-chat/`), or pastes a brief they wrote and answers what it left open. The writer (`src/writer.js`) puts their taste into words from a phrasebook (`src/words.js`), plain or oblique. A stand-in assistant (`src/reader.js`) reads those words with a lexicon of its own and offers its readings at the playback; the person agrees to what sounds like them. The decision-maker settles the board. The brief's own merge makes the brief and its directions.
2. **The versions.** The review's own build (`review/build.js`) makes the round from the brief, and the review store (`review/src/app.js`, on the lead store's stand-in database) opens it.
3. **The screen.** Every person looks at every version in Chromium (`src/eyes.js` reads colours, type, room, the first screen, the lists and the corners off the page), scores it, marks what they would change with the ways the screen offers (read from the screen's own list), takes a set from another version, and hands in. A part of the home page they want high that the version can show but doesn't is asked for with the screen's way of adding it. The decision-maker chooses the version to work from, answers the change lines the store writes, and sends the round back or approves, with views at both widths and the ticks the approval gate asks for.
4. **The next round.** The round's outcome goes into the brief through the review's own next-round step, and the next round is built. Rounds go on to approval, the round limit (six), or a stop the flow itself makes.

**How the decision-maker judges a line that changes the layout.** The screen draws each such line beside it (the review's read-me says how), and by default the decision-maker judges it from that drawing alone: the same eyes read the drawing as they read the versions, and the line is worth what the drawing looks like to them (`--layout drawn`). A line with no drawing looks like nothing; one the screen says the next drafts could not be built with is declined. `--layout words` judges such a line from its words alone, which an invented person cannot picture either: it looks like nothing, as it would to most real clients. `--layout foresight` foresees it exactly as the build will make it, as the panels did before the lines were drawn; an invented person can, a real client cannot. Which lines: `--scope structural` (the default) another first screen or other lists, what a version's structure is; `--scope layout` also a part moved, left out or added and another heading typeface. Every other line (a colour a step calmer, say) is judged as before, from what it says it changes. Only `drawn` builds the drawings, which roughly doubles a run.

A person acts on their own taste and on what the screen shows, never on what the generator did inside; the tests in `test/walls.test.js` read the modules' imports to hold that. Beside them a judge keeps score: it reads each version's own build record and every hidden taste, and nothing it reads reaches a person.

## The numbers

Each match is from 0 to 1: the share of a person's care that a site meets. A panel's blend counts every person the same. The report gives, for each panel: the **ceiling** (the best blend one setting at a time could give), the **brief** (the merged brief's own settings), the **best version offered** in the first round, the version **chosen** to work from, the **final** one, the rounds to approval, and who would turn the end result down (a score of 2 or less, as they would give it on the screen). It also counts the marks that had no way on the screen, the change lines that build nothing, the asks made on a version nobody worked from and the lines those asks still gave the version worked from, and how often the eyes saw what was built.

## Where the simulation is weaker than real people

- **Nobody acts on words.** A change the screen has no way for is kept as a record for a person to make. In real use someone on the team reads it and may change anything; here nobody does, so a record changes nothing.
- **Taste is a short list of settings.** Real taste includes things no setting names (a picture, a feeling about a word), and changes as people see more.
- **The people are consistent.** They don't tire, change their minds, talk to each other outside the screen, or misread a label. Each makes at most four marks a round, on the version they like best.
- **The words come from a phrasebook,** and the stand-in assistant reads with its own lexicon. A real assistant reads looser words better, and real people say things no phrasebook holds.
- **The eyes are measurements.** They see a modern serif as a classic one, and once in a while a first screen as another family (each miss is listed in the report). They read how lists are set out from the longest list whose items lead to other pages (the offers, case studies or articles, as a page's way of setting out lists draws them); only where no list leads anywhere, from the longest list. Before, they read the longest list of all, often the steps of a method, which no way of setting out lists changes: a decision-maker who judged lists from drawings saw no change. The first screen is not one of the page's lists (a centred journal opens with its newest articles side by side). Items far wider than the others are the first one large, also when there are only two and the large one stands over the other; unboxed items one under another are rows when each reads across, its words beside its heading, and ruled columns when each is a block under a rule, heading over words, as an airy page, with room for one column, draws them. `test/eyes-built-lists.test.js` holds each way on pages the core builds. Where a page sets out its lists in more than one way (a journal's case studies as a table, articles as a list), the eyes go by the longest list and the judge by the offers: with fewer offers than articles they can differ.
