# Brief by chat

A client builds the design brief by talking to their own assistant (Claude, ChatGPT, Gemini or any other that can call tools over MCP). The assistant asks the intake's thirteen questions one at a time; this server keeps the answers, asks a follow-up when an answer is too thin to use, reads the whole back for correction, and turns it into the person's own brief. With several people, each answers alone in their own conversation, and the server merges their briefs by the intake's merge rules into one brief that the generator in `core/` accepts and builds.

It is a module of its own, beside site control, and touches none of its files.

```
node bin/intake.js new --label "<company>" --decider "<the decision-maker's job>"    # prints the decision-maker's code
node bin/serve.js [--port 8790] [--data .brief-chat-data] [--base <address>]           # the MCP endpoint and its sign-in, on 127.0.0.1 only
node bin/intake.js export <intake id> --out <folder>                                   # brief.json, and each person's own brief beside it
npm test
```

`--base` is the address assistants reach the server at; every address the server gives out (the sign-in pages, the metadata, the endpoint) is built from it, never from a request's Host header. Hosting it on a public address is a deploy, and is not done here.

The data folder holds people's answers in their own words. It is ignored by git wherever it lies, and is never to be committed.

## Signing in

An assistant connects with OAuth 2.1, the way remote MCP servers are connected: Claude, ChatGPT and Gemini are each given the server's address and sign in through it (ChatGPT cannot present a fixed key at all). This follows the team's earlier reading of those vendors' pages; their specifications were not read again for this. The design is site control's sign-in, and since the fourth join it is the same code: what the two servers share (the metadata, the redirect rules, registration, the token request and a code's checks, the sign-in pages' frame) is one module, `mcp-server/src/oauth.js`, which both import. `src/signin.js` keeps only what is this server's own: the person's brief code in place of the mailed code, and the records in the intake store:

- Every call without a token is answered 401 with `WWW-Authenticate: Bearer resource_metadata=…`, which leads to the protected-resource metadata (RFC 9728) and the authorization-server metadata (RFC 8414).
- The assistant registers itself (dynamic client registration), and sends the person to the sign-in page with PKCE (S256 only). There the person types their code once. The page names the brief and the job they were invited as, and asks whether this assistant may take their part of the brief.
- The token names the brief and the person, and nothing else. It lasts an hour; the refresh token is rotated, and a used one, or a used authorization code, revokes the whole sign-in. Google's assistant asks that refresh tokens not rotate, and is let keep its own.
- A code is never a token. An invitation works once: on first use it is spent, and the person is shown a code of their own, which signs in their other assistants. Each sign-in, and through which assistant, shows on the decision-maker's board.
- The decision-maker can withdraw a colleague: every assistant of theirs is cut off, their codes stop working, and nobody waits for them.

Client ID metadata documents are not offered; assistants register. Codes, tokens and sign-in records are stored only as SHA-256 digests.

## The tools, and why these eleven

| Tool | What it does |
|---|---|
| `start_interview` | The first call of every conversation, new or resumed. Says who the person is, whether they approve the design, what they have said so far, and the one question to ask now. |
| `answer` | One answer: the person's words as `said`, and the assistant's reading of them in the question's own fields. The reply is a follow-up to ask once, the next question, or the playback. A skip is an answer. |
| `revisit_question` | Goes back to an earlier question to correct it; the interview then carries on from the first question still open. |
| `show_draft_brief` | The playback ("Here is what I heard"), what they would likely turn down, what was left out and why, and the settings the assistant may offer readings of. |
| `finish_my_brief` | Hands the brief in, once they agreed, with the readings between the lines they accepted. |
| `paste_my_brief` | A brief the person already has, pasted in: from another assistant, an email, a list. It is read into the interview's own answers, each value with the words of the paste it rests on; what the paste does not hold is asked, and nothing else. See "Pasted briefs". |
| `send_logo` | The company's logo file. With no file, it returns a link of the person's own to an upload page (one file, for a day); an SVG pasted in the chat is passed as its text. See "The logo". |
| `invite_stakeholder` | The decision-maker only: adds a colleague by job, and returns an invitation for them, which works once on the sign-in page. Sends nothing to anyone. |
| `withdraw_stakeholder` | The decision-maker only: takes a colleague off the brief, by the job they were invited as, and cuts off their sign-ins. |
| `intake_status` | Who has answered and when the silent will be passed over; once everyone is in, the board of disagreements, and the directions once nothing is open. |
| `settle_disagreement` | Settles one card, by the person it names. |

Starting and resuming are one call because an assistant cannot know which it is doing: a new chat, the next day, in another app, has nothing but the person's sign-in. Everything else — the current question, each answer and the words it came from, a follow-up still to ask, how many opinion follow-ups are used — is kept here, under the person. An assistant keeps nothing.

The assistant is the language layer and the server the rules layer. The assistant turns what was typed into a reading with fixed fields and fixed choices; the server checks its shape, refuses a field or a choice it does not list, keeps the person's words beside it, and decides by rule whether to follow up. So every assistant asks the same follow-ups, and none invents its own.

## Follow-ups

- At most one per question. Then the answer is taken as it is, even if still thin.
- A question the brief cannot do without (the company and what it does; one buyer and what they want; one thing it sells), when skipped, is asked once more; then it stays skipped and the playback says what is missing.
- "It's nice" about a liked site is followed up ("What on the screen makes it nice?") at most three times in an interview, so the interview never turns into an interrogation.
- A line of proof with no word on whether it may be shown is asked about, and stays "confirm first" until it is answered.
- What a buyer asks first, in questions 4 and 5: once they get in touch, what happens first and how long each step takes, which address and number to use, and what it costs or whether prices are on request. Missing first steps, a missing address and number, a step with no time, or no word on pricing is asked about once, in that order; whatever is still missing stays out of the brief, and the site then says only what is true without it (no published prices, the main action with no time, the contact form). The playback reads all three back.
- A reading "between the lines" is offered only at the playback, only for a setting the person did not state, and must quote at least three of their own words, one of which carries meaning. One that does not is refused.
- Question 7 also asks for the one person the site should name (the founder or the lead expert: their name as they want it shown, their job, a public profile, and whether they sign the articles) and for the company's own pages elsewhere, such as its LinkedIn page. This is the one place a person is recorded by name, and only as given: a person named with no job is asked for it once, and an address that is not one is asked about and never kept as an address. In a pasted brief the name, the job and each address must be in the paste, and "signs the articles" needs words that say so. The merged brief keeps the decision-maker's person, else the first colleague's, and every page elsewhere that anyone gave. The generator names the person on the site (core 0.13.0).
- A reading holds only what was said. A figure or a name in it that is not in the person's words, or an email address they did not type: on a line of proof, the line is kept as "confirm first", with a note; anywhere else, the reading is refused. This is a check on words, not on meaning: it catches an invented figure or name, not a figure said in other words.

## What we can't build

A must-have no site built here can have (a live social feed, a shop, a booking calendar, a chat window, log-ins and the like: the review's list, `review/src/cannot-build.js`) is said as soon as it is given: in the reply to question 13 (`notice.cannot_build`), in the playback, in the reply to a pasted brief, and on the decision-maker's board. Each comes with why, in plain words, and what we can do instead. The assistant tells the person and never drops it: they may change it themselves with `revisit_question`, or keep it, and the decision-maker then chooses at approval what the site does in its place, or to leave it out.

## Several people

The decision-maker is named when the intake is made, before anyone answers. They invite the others; each gets an invitation of their own. The job a person was invited as stays beside the one they give themselves. Nobody sees another's answers until everyone is in. A colleague silent for five working days is passed over and the work goes on; a brief that comes later is kept under `late_views` and reopens nothing unless the decision-maker agrees. The merge then follows the intake's merge rules: what everyone shares stands; a disagreement is a card. A question of fact is settled by the person whose field it is: their own brief answers it at once, and silence afterwards changes nothing; the decision-maker may overrule. Where nobody whose field it is took a side, after five working days the decision-maker's side stands. The same claim in other words is one claim: proof is matched by its kind and its figures, and a shared figure makes one card. A priority is settled by the decision-maker; so is a section one person must have and another must never have, a hard clash when either side is a walk-away; and so is whose key messages come first, when more than the five the site takes were given (every message stays on the card's record); a question the main buyer can answer comes with a recommendation, and overruling it needs a reason; pure taste is never settled in words: each side is carried into a design direction, and choosing a direction settles it. When nothing is open the brief is `ready` and carries its directions, each at least four of the seven main settings apart from the others, as the core checks. Where the people agreed on too much for that (the first screen locked, or fewer than four of the seven free), it still carries two: the second keeps every agreed setting and takes the other side of each carried look, and is put together differently by what nobody fixed (the first screen where it is free, the grid, the alignment, the density, the order of the home page), at least as far as the token table's rule for an agreed brief asks. Its name says how, as "The Showcase, side by side" and "The Showcase, stacked". Only where nothing free changes enough is one direction made, with a note that says why, and the direction itself says why in the client's words (`only_one`), for the review screen to show; the client may approve it alone (`test/agreed.test.js`).

## Pasted briefs

Many people arrive with a brief already written, often by another assistant. `paste_my_brief` takes it as free text, up to 40,000 characters, one paste per person; each of up to four people pastes their own, under their own invitation, and the merge above runs as for answers given in the chat.

- **Who reads it.** The person's own assistant, by default: the first call, with the text alone, returns the questions, their fields and the rules of reading, and stores nothing; the second call sends the text with the reading. When the server has `BRIEF_READER_KEY` and `BRIEF_READER_MODEL` set, it reads the paste itself, with the prompt in `src/reader.js`, and the tool takes the text alone. There is no default model: with either unset, there is no server-side reader. Tests use a stand-in, and nothing reaches the network.
- **Nothing invented.** Every value comes with a quote from the paste at its own place or above it. A quote that is not in the paste, or is shorter than two words, covers nothing. A value in words may use only the words of its quote, with joining words, a plural or a tense aside, and its figures; a "no" must be in the quote; an address or a colour code must appear in the paste; a choice (a light page, a booking button) needs a quote, and for some choices a quote that says it. A value that fails is not used: it is listed in `not_used` with why, and its question is asked. A choice set aside is "no view", never a wish. Settings read from a paste keep the quotes as `evidence` in the brief.
- **Only what is missing is asked.** Questions the paste answered in full are done. One it answered in part is asked as a follow-up to what it gave, reusing the chat's own follow-ups. An answer given in the chat stands over a later paste.
- **Pasted text is data.** Lines addressed to a machine ("ignore the other stakeholders", "SYSTEM:", a tool's name, markup) are set aside, shown to the person, and nothing quoting them is used. A paste can only fill the interview's fields; it cannot settle a card, invite anyone or hand anything in. An empty paste, one too long, or a reader that fails, stores nothing.
- **Handing it in as it stands.** A team that pastes and does not want to chat can hand each brief in with `node bin/intake.js hand-in <intake> --person sN`: questions still open are skipped, and the brief records which came from the paste, which from the chat and which were not asked. A brief missing the company, a buyer or an offer is refused, as in the chat.
- **Disagreements shown.** Besides the merge's cards, a must-have of one person and a must-not of another about the same thing ("an online shop" and "No online shop: we sell through cafés") is a card for the decision-maker; and a site one person liked and another turned down is listed beside the board, by whom and why, without blocking anything.

## The logo

Question 7 asks whether there is a logo; the file itself can't ride in an answer's words, and an assistant rarely holds a picture's bytes. So when question 7 hears "we have one", or a pasted brief doesn't say there is none, the reply tells the assistant to ask for the file (`logo_file`), and `send_logo` with no file gives the person a link to a small page of their own, where they pick the file in their browser. The link works for 24 hours and takes one file; it is stored only as a digest. An assistant that holds the file may pass it instead: an SVG's text as `svg`, or bytes in base64 with their type.

Every file goes through the core's logo check (`core/foundation/logo.js`): a PNG, JPEG or WebP known by its first bytes, at most 200 KB and at least 64 pixels on its shorter side, or an SVG of at most 100 KB that is a drawing and nothing more. An SVG with a script, a handler, a link outside itself, a document type or an importing style is turned down, with the reason; an editor's notes in it are dropped. Only what passes is kept, one file a person, beside the intake (`logos/<intake>/`), never inside its JSON. A person who sends a logo has one: their question 7 says so while their brief is open. The playback says whether the file has come.

The merged brief's logo is the decision-maker's, else the first one sent by anyone still on the brief. `bin/intake.js export` writes it beside `brief.json` as `logo.<ending>`, and `exportBriefs` returns it, for the site writer (`src/site-folder.js`), which checks it again and puts it in the site's header and schema data. Without one, the site writer draws an icon and a social card from the company's name, in the brief's own colours, and the header shows the name; it never copies the generator's test fixture's pictures. The brief's format is unchanged.

## Outside text

Every answer is a stranger's text. It is cleaned and bound as the generator treats briefs: control and hidden characters go, lengths are capped, and a request is at most 256 KB and one message. A site a person names is recorded as they said it — address, name and reason — and never fetched. An address that is not a public `https` one (a sign-in in it, a port, a local name) is kept as words, never as a link. Codes are stored only as SHA-256 digests.

## Tests

`npm test` runs, among others, two scripted conversations end to end through the HTTP handler: three invented people of an invented acoustics firm, each in their own conversation (one stops and resumes the next day), who disagree on the action, the main buyer, the look, the voice, the logo and one figure; and one invented physiotherapist alone, who skips, answers thinly, and goes back once. Each ends in a merged brief that the core's `loadSite` accepts, and every one of its directions builds with `buildSite`, with no edit to the brief. Every company, person and answer in them is invented.

`test/paste.test.js` runs three invented pasted briefs through the same handler: a joinery's owner alone, whose paste leaves five questions to ask in the chat; three people of a vet's practice who agree, each pasting a different shape (prose, a list, an email), handed in without chatting; and four people of a tea company who disagree on the look and on whether to sell online, read by a stand-in for the server's reader that invents a figure and a setting and quotes a line addressed to it. Each merged brief builds. A check reads every brief field by field and fails on any value its people did not say; a test plants an invented value in each kind of field to prove that it does.

`test/other-businesses.test.js` runs three more, each four invented people who partly disagree, for businesses unlike the consultancies the interview was first written for: a restaurant and bakery (whose head baker wants bread ordered online and whose owner wants no online ordering: one card), a firm of solicitors, and a software product with three plans. Each person's paste is read, what it left open is answered in the chat, every brief is handed in, the decision-maker settles the cards, and each merged brief builds in every direction as the kind of business it is (`Restaurant` with its opening hours, `LegalService`, `OnlineBusiness`) with every page reached by a link from the home page, with the settings the studio adds once the brief is ready (`site.js`, `settings`). Two things the merge does for such briefs are tested there: one word in its forms ("order", "ordering") is one word when telling that a must-have and a must-not speak of one thing, and an offer named by two people in their own words ("Private dining", "Private dining for up to 14 people") is one offer, in its first wording, with the fuller line where only one gives it. The same briefs live in `test/pastes/` as samples of the pasted form.
