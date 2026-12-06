# Brief by chat

A client builds the design brief by talking to their own assistant (Claude, ChatGPT, Gemini or any other that can call tools over MCP). The assistant asks the intake's thirteen questions one at a time; this server keeps the answers, asks a follow-up when an answer is too thin to use, reads the whole back for correction, and turns it into the person's own brief. With several people, each answers alone in their own conversation, and the server merges their briefs by the intake's merge rules into one brief that the generator in `core/` accepts and builds.

It is a module of its own, beside site control, and touches none of its files.

```
node bin/intake.js new --label "<company>" --decider "<the decision-maker's job>"    # prints the decision-maker's code
node bin/serve.js [--port 8790] [--data .brief-chat-data]                              # the MCP endpoint, on 127.0.0.1 only
node bin/intake.js export <intake id> --out <folder>                                   # brief.json, and each person's own brief beside it
npm test
```

The data folder holds people's answers in their own words. It is ignored by git wherever it lies, and is never to be committed.

## The tools, and why these eight

| Tool | What it does |
|---|---|
| `start_interview` | The first call of every conversation, new or resumed. Says who the person is, whether they approve the design, what they have said so far, and the one question to ask now. |
| `answer` | One answer: the person's words as `said`, and the assistant's reading of them in the question's own fields. The reply is a follow-up to ask once, the next question, or the playback. A skip is an answer. |
| `revisit_question` | Goes back to an earlier question to correct it; the interview then carries on from the first question still open. |
| `show_draft_brief` | The playback ("Here is what I heard"), what they would likely turn down, what was left out and why, and the settings the assistant may offer readings of. |
| `finish_my_brief` | Hands the brief in, once they agreed, with the readings between the lines they accepted. |
| `invite_stakeholder` | The decision-maker only: adds a colleague by job, and returns a code for them. Sends nothing to anyone. |
| `intake_status` | Who has answered and when the silent will be passed over; once everyone is in, the board of disagreements, and the directions once nothing is open. |
| `settle_disagreement` | Settles one card, by the person it names. |

Starting and resuming are one call because an assistant cannot know which it is doing: a new chat, the next day, in another app, has nothing but the person's code. Everything else — the current question, each answer and the words it came from, a follow-up still to ask, how many opinion follow-ups are used — is kept here, under the code. An assistant keeps nothing.

The assistant is the language layer and the server the rules layer. The assistant turns what was typed into a reading with fixed fields and fixed choices; the server checks its shape, refuses a field or a choice it does not list, keeps the person's words beside it, and decides by rule whether to follow up. So every assistant asks the same follow-ups, and none invents its own.

## Follow-ups

- At most one per question. Then the answer is taken as it is, even if still thin.
- A question the brief cannot do without (the company and what it does; one buyer and what they want; one thing it sells), when skipped, is asked once more; then it stays skipped and the playback says what is missing.
- "It's nice" about a liked site is followed up ("What on the screen makes it nice?") at most three times in an interview, so the interview never turns into an interrogation.
- A line of proof with no word on whether it may be shown is asked about, and stays "confirm first" until it is answered.
- A reading "between the lines" is offered only at the playback, only for a setting the person did not state, and must quote their own words. One that does not is refused.

## Several people

The decision-maker is named when the intake is made, before anyone answers. They invite the others; each gets a code of their own. Nobody sees another's answers until everyone is in. A colleague silent for five working days is passed over and the work goes on; a brief that comes later is kept under `late_views` and reopens nothing unless the decision-maker agrees. The merge then follows the intake's merge rules: what everyone shares stands; a disagreement is a card. A question of fact is settled by the person whose field it is (after five working days of their silence the decision-maker's side stands); a priority by the decision-maker; a question the main buyer can answer comes with a recommendation, and overruling it needs a reason; pure taste is never settled in words: each side is carried into a design direction, and choosing a direction settles it. When nothing is open the brief is `ready` and carries its directions, each at least four of the seven main settings apart from the others, as the core checks.

## Outside text

Every answer is a stranger's text. It is cleaned and bound as the generator treats briefs: control and hidden characters go, lengths are capped, and a request is at most 256 KB and one message. A site a person names is recorded as they said it — address, name and reason — and never fetched. An address that is not a public `https` one (a sign-in in it, a port, a local name) is kept as words, never as a link. Codes are stored only as SHA-256 digests.

## Tests

`npm test` runs, among others, two scripted conversations end to end through the HTTP handler: three invented people of an invented acoustics firm, each in their own conversation (one stops and resumes the next day), who disagree on the action, the main buyer, the look, the voice, the logo and one figure; and one invented physiotherapist alone, who skips, answers thinly, and goes back once. Each ends in a merged brief that the core's `loadSite` accepts, and every one of its directions builds with `buildSite`, with no edit to the brief. Every company, person and answer in them is invented.
