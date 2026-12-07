# The journey showcase

A click-through of one invented client's whole journey, screen by screen, made from the real
pieces running on one machine: the sign-up, the brief interview, the sample first screens, the
review, the go-live module, the Yomli inbox and site control. Every picture is a screenshot in
Chromium, bar seven pages drawn from the run's real output, each labelled at its top. Nothing is
published, deployed, charged or mailed, and no model is called.

The client is Fennick & Rye, an invented restaurant and bakery whose four people's briefs are the
brief interview's own test (`brief-chat/test/pastes/fennick.js`). Every name and address is made
up; addresses end in `.example.com`.

```
export SHOWCASE_OUT=<folder for the page>   SHOWCASE_WORK=<scratch folder>
./run.sh                 # every step in order
./run.sh 5-live.mjs      # one step (each reads what the steps before it left in SHOWCASE_WORK)
```

| Step | What it shows | How it runs |
|---|---|---|
| `1-signup.mjs` | plans, sign-up, payment, the welcome mail, the account page | the sign-up Worker in Node on the database stand-in, with its own stand-in for Stripe and its stand-in mailbox |
| `2-brief.mjs` | the brief's sign-in, four people's briefs (pasted, and by chat), the logo, the board | the brief interview's server in Node; the people's words and the assistant's readings from its test data |
| `3-samples.mjs` | sample first screens and everyone's reactions | `bin/samples.js`, `samples/serve.js`, then `bin/samples-apply.js` |
| `4-review.mjs` | two versions, two rounds of review, the choice in place of the Instagram feed, approval | `bin/review.js`, `review/serve.js`, `bin/next-round.js` |
| `5-live.mjs` | going live, a Yomli article arriving, site control by conversation | the front, site control and the publisher's stand-in for Cloudflare, as `mcp-server/test/inbox.test.js` sets them up |
| `6-transcripts.mjs` | the two conversations, drawn as chats | from the record of real tool calls that steps 2 and 5 keep |
| `7-page.mjs` | the page itself, `index.html` beside `shots/` | |
| `8-pdf.mjs` | the same page as a PDF | Chromium's print |

Cloudflare's local runtime is never started: the Workers run in Node with the stand-ins their
tests use. The four briefs are the test's as they are. The marketing lead's "our Instagram feed on
the home page" is something no site built here can have: the brief server says so at their paste,
the must-have stays in the brief, and at approval step 4 has the owner choose a link to their
Instagram page in its place, on the screen (`bin/next-round.js` then prints it as left for the
team; nothing adds the link by itself). One change to the invented client is made here and said on
the page: the Yomli expert is written into the site's settings by hand (no tool sets it). One-time
codes and links are blurred in the pictures.

## Scores

Step 5 draws the approved build's scores beside provalytics.com, and stops if they are missing.
Run the scorecard after step 4, reading provalytics.com whole (no page limit: a 60-page read
gives it lower schema, feeds, links and page-basics scores than a full one):

```
node bin/scorecard.js "Fennick & Rye (approved build)=$SHOWCASE_WORK/fennick/site" \
  "provalytics.com (live, every page)=https://provalytics.com" --md "$SHOWCASE_WORK/fennick/score-vs.md"
```

## Wait for every frame

The sample screens hold one frame per sample. Chromium leaves a frame outside the window
undrawn, so step 3 brings each into view and waits for its first screen, and its whole-page
pictures are taken with the window as tall as the picture (`stretch` in `lib.js`).
