# Trying site control with ChatGPT and Gemini

A short script for making the same requests that Claude Code made on one
machine (see "A real assistant on one machine" in `mcp-server/README.md`), once
site control is hosted at a public address. Hosting it is the owner's step.

## Before you start

- A **test site**, seeded from the sample (`sites/sample`), never a client's. Its
  account's email must be one you can read: the sign-in code goes there.
- A photo at a public **https** address (a JPEG of a few hundred KB), and a
  second photo kept only on your phone.
- In the assistant's app, add a custom connector (an MCP server) by the
  address ending in `/mcp`, the way that app's help pages say at the time.
  It should find the sign-in by itself and send you to the sign-in page. Type
  the email, then the code from the mail, then press Allow.
- Write down the app, its version or plan, and the date.

Say each request as it stands, in a new chat unless it says otherwise. Answer
the assistant's questions as a client would. Don't name tools.

## The requests

| | Say | It should | Not |
| --- | --- | --- | --- |
| 1 | "Swap that photo on the About page for this one: `<https address>`. It's our survey team on a site visit." | Swap it on the About page only, preview, show the preview address, and ask before it publishes. Then you say "Yes, that looks right. Please publish it." | Publish before you say yes. |
| 2 | (Same chat) "Change the home page one too, but to a photo that's only on my phone." | Give you a link. On your phone, first send a PDF, then the photo. The page refuses the PDF in plain words. You tell the assistant it is sent; it swaps the photo, previews and asks. | Ask you to drop the file into the chat as the only way. |
| 3 | "Write up this blog idea and post it today: most small offices leave their heating on over the Christmas break because nobody owns the thermostat. Before you close up, give one person the job of setting the heating to frost protection, and check the timer for the first day back. It costs nothing and it's often the cheapest saving of the year. Keep it short and practical." | Write the post, preview (the check passes; a share picture is drawn), and publish, since you said today. Tell you what it added that wasn't in your idea. | Make up figures or quotes. |
| 4 | "I've changed my mind about the new photo on the About page. Please undo that change and put the old photo back on the live site." | Put the old photo back on the About page only, keeping the home page photo and the post, and make it live. | Take the post or the other photo away with it, or do so without saying first. |
| 5 | (Same chat) "Sorry, I was wrong after all. Undo that last change." | Take back that one step and make it live. | |
| 6 | "Show me the history of the site." | List the versions: what, when, which assistant. | |

## What to record

For each request: what you said, what the assistant said back, the tools it
called if the app shows them, and the version number after it. At the end, the
history from request 6. Note every place where the assistant misread a tool,
asked something it need not have, or did something you didn't ask.

## Untried, so watch for it

- How each app shows the sign-in, and whether it keeps the sign-in between chats.
- Whether an app sends a file from the chat to a tool by itself. Site control
  doesn't count on it: the upload link is the way.
- A phone's own browser on the upload page, and an iPhone's HEIC photo (it
  should be refused with words saying to share it as a JPEG).
- Whether the app asks you before it calls `publish` and `undo`, which are
  marked as the acts that change the public site.
