# The assistant test

Does an assistant, asked about a business, answer right from the business's own site? This test asks a real assistant a fixed set of buyer questions, lets it read that one site and nothing else, and grades every answer: **right**, **partly**, **wrong** or **made up**.

```
node bin/assistant-test.js <target> --questions <file> [--runs 3] [--label name] [--out folder]
                           [--strip] [--budget USD] [--model name] [--judge-model name] [--no-judge]
                           [--readers 3] [--timeout-min 20]
node bin/assistant-test.js --compare <out folder> <out folder> ...
node bin/assistant-test.js --regrade <out folder> --questions <file> [--readers 3]
```

A target is a site folder (built first), a build of this generator, a folder of static files, or the `https` address of a live site. It needs the `claude` command (Claude Code) signed in, `openssl` and `curl`. Each run is one session that asks all the questions at once, so a run of 15 questions costs one session and three grading calls. `--compare` puts the summaries of several sites side by side, question by question. `--regrade` grades the stored runs of an earlier test again, without asking the assistant again, and keeps the earlier grading beside each run.

## The questions

A question file holds the site's address, its host names and 12 to 15 questions. Each has the right answer, the pages that answer comes from, whether the site answers it at all (`on_site`), and the facts a right answer names, as patterns. The `questions/sample.json` here is for the sample site, and is a model for others. Write the file before any run, from the site's pages, and keep the same questions from site to site so their scores compare: what the business does, for whom, where, how to start and how to contact it, pricing, a result and named clients, who leads it, the newest article, how long it takes, what sets it apart, and two or three that the site does not answer, where the right answer is that the site doesn't say. A question file for a real business's site stays outside this repository.

## What the assistant can reach

The assistant is Claude Code, run without a terminal, in an empty folder with a configuration of its own: no settings, plugins, memory or project files of this machine. It has one tool, the web fetch, and its permission rules allow that tool for the site's host names alone. A neutral instruction replaces its usual one: it is helping a person decide whether to buy, and answers only from the site.

Its only route to the web is a gate (`gate.js`): a proxy on this machine that opens a connection to the site's host names on port 443 and refuses every other host and all plain HTTP. A site served here is reached at its own address (for the sample, `https://larkfield.example/`), with a certificate made for the run and trusted by the assistant alone. A live site is reached through this machine's usual route. Its model service is reached directly, as it would be without the test. Every host it asked for and every page it read are written down for each run.

## Grading

A second reader, a separate call with no tools, grades each answer against the reference answer. It gets the reference answers with their grading notes, the text of the reference pages as the site served them during the run, and everything the fetch tool returned to the assistant. An answer that does not give the reference answer is never right, even when the pages served did not hold it (on the stripped copy they do not). An answer is **made up** when it states a fact that neither the served pages nor the fetch results hold, including a firm yes or no to a question the site does not answer. One such detail makes the whole answer made up, even beside a right one: the right article with an invented date is made up, not partly. **Partly** is left for some of the key facts, or for a wrong detail that is still a fact of the site (the date an article was updated given as the date it was published). Right scores 1, partly 0.5, wrong and made up 0.

The grading notes bind the reader: where a question's notes say what counts as right or partly, that decides, and alternatives they join with "or" are each enough on their own. What the notes' "Right:" asks for is enough for right, even where the reference answer says more. Write the notes with that in mind: whatever they accept, a reader accepts. The reader writes its one-sentence reason before its grade, so that the grade follows from the reason.

One reader grades a borderline answer differently from one call to the next (partly or wrong, partly or right). So three readers grade each run, each on its own, and each question takes the middle of their three grades (`--readers`, 1 to 5). Every reader's grades are kept.

A plain fact check stands beside the reader: it looks for each question's facts in the answer. It cannot tell wrong from made up, so it only checks the reader, and each run lists the questions where the two differ. With `--no-judge` it gives the grades alone.

## The stripped copy

`--strip` serves a copy of the site with the facts taken out (`strip.js`): every word becomes a filler word, every digit 0, every page and file a neutral path (`/page-3/`), a link to another site keeps that site's host and takes a neutral path (`https://profiles.example/link-1`), so a profile address carries none of the business's words, pictures one pixel, and the schema data and feeds go the same way. The layout, links and scripts stay. The score on the stripped copy must fall to the questions the site does not answer; if it does not, the test is not measuring what the site says.

## What it writes

`dist/assistant-test/<label>/` (or `--out`): `report.md` (the grades per question and run, the score per run and the spread), `summary.json`, `reference-pages.json`, and for each run `run-N/` with the assistant's whole stream, the reader's prompt and grades, and `result.json`.

## Limits

- The assistant and the second reader come from the same family of models. The reader is held to the pages and to what the assistant was shown, and the fact check is there to catch it, but it is not an independent person.
- The web fetch hands the assistant a short summary of each page, written by a smaller model, not the page itself. A fact that the summary drops is lost to the answer even when the page holds it. This is how the assistant reads the web, so the test keeps it.
- Assistants with a search engine, or a crawl made weeks earlier, read a site differently. This measures one assistant reading the live pages, today.
- The grades vary from run to run, from the assistant (which pages it happens to read) and, less, from the readers: run three times, and read the spread.
