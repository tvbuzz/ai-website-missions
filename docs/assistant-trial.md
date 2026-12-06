# Trying site control with ChatGPT and Gemini

A short script for making the same requests that Claude Code made on one
machine (see "A real assistant on one machine" in `mcp-server/README.md`), once
site control is hosted at a public address. Hosting it is the owner's step.

## Before you start

- Site control is **hosted** at a public https address, `https://<host>`, with
  the assistants' address `https://<host>/mcp`. Hosting it is the owner's step.
- A **test site**, seeded from the sample (`sites/sample`), never a client's. Its
  account's email must be one you can read: the sign-in code goes there.
- A photo at a public **https** address (a JPEG of a few hundred KB), and a
  second photo kept only on your phone.
- Write down the app, its version or plan, and the date.

## Connect each assistant

Tick each line. Signing in is the same everywhere: the assistant opens site
control's page; type the account's email, then the code from the mail, pick the
test site, press Allow.

**ChatGPT** (on the web, in a Business, Enterprise or Edu workspace where you may
create apps; Free, Plus and Pro were not confirmed)

- [ ] Turn on developer mode, then add a custom MCP server, as OpenAI's
      developer-mode page says at the time.
- [ ] Address `https://<host>/mcp`; authentication OAuth. Leave how ChatGPT
      registers to ChatGPT: by its identity document, or by registering. Site
      control takes both and needs no address allow-listed.
- [ ] Sign in. Then make the requests below.
- [ ] Note whether ChatGPT asked before `publish` and `undo` (they are marked
      as acts that change the public site; reading tools are marked read-only).

**The Gemini app** (gemini.google.com on the web; a personal Google account,
18 or over, in the US, in English, with History on)

- [ ] Open developer mode for connected apps (gemini.google.com/devmode) and add
      `https://<host>/mcp`. Gemini registers itself.
- [ ] Only if it asks for a client ID and secret instead: make one on the
      host, with the return address Gemini's form shows:
      `node bin/token.js client --hosted --url https://<host> --name "Gemini" --redirect <that address>`
      (in `mcp-server/`, with `INTERNAL_URL` and `INTERNAL_SECRET` set).
      Paste both under "Show more", "Advanced features". The secret is shown once.
- [ ] Sign in, make the requests, and leave a chat and open a new one: the
      connection should stay.
- [ ] Disconnect at the end; site control should show the connection cut off
      (`node bin/token.js list --hosted --url https://<host> --account <id>`).

**Gemini Enterprise** (an admin of a Gemini Enterprise app)

- [ ] Make its client on the host:
      `node bin/token.js client --hosted --url https://<host> --name "Gemini Enterprise" --redirect https://vertexaisearch.cloud.google.com/oauth-redirect`
- [ ] Add a custom MCP server data store. Server URL `https://<host>/mcp`,
      authorization URL `https://<host>/authorize`, token URL `https://<host>/token`,
      the client ID and secret from the step above, scopes
      `site:read site:write site:publish offline_access`.
      **Tick PKCE** (site control refuses a sign-in without it). Leave HTTP Basic on.
- [ ] Allow-list the host's domain where the set-up asks for the domains.
- [ ] Check that the host's certificate is RSA or ECDSA P-256 (Google refuses
      P-384 and P-521) and that the host has an IPv4 address.

**The Gemini CLI** (any computer with a browser)

- [ ] In `~/.gemini/settings.json`:
      `{ "mcpServers": { "site": { "httpUrl": "https://<host>/mcp" } } }`
- [ ] Start `gemini`; it finds the sign-in by itself (or run `/mcp auth site`)
      and opens the browser. Sign in within five minutes.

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

## What each assistant asks of the server

Read on 6 December 2026 from each maker's own pages; where a page could not be
read from where this was written, the line says so. "Met" was proven by a test
that plays that assistant on one machine (`mcp-server/test/assistants.test.js`),
not by the app itself.

| Assistant | What it asks | Site control | Source |
| --- | --- | --- | --- |
| ChatGPT | Streamable HTTP (or SSE) at an https address ending `/mcp` | Met | developers.openai.com/api/docs/guides/developer-mode; developers.openai.com/apps-sdk/deploy/connect-chatgpt |
| ChatGPT | Protected-resource metadata (RFC 9728) with `resource` and `authorization_servers`, or a 401 pointing to it | Met | developers.openai.com/apps-sdk/build/auth |
| ChatGPT | Authorization-server metadata (RFC 8414 or OpenID); its `issuer` the same as `authorization_servers` | Met | same |
| ChatGPT | PKCE S256, listed in `code_challenge_methods_supported` | Met | same |
| ChatGPT | `resource` on the authorization and token requests; tokens held to that audience | Met | same |
| ChatGPT | Known by its identity document (`client_id_metadata_document_supported`), client id `https://chatgpt.com/oauth/client.json`; proves itself with `none` or `private_key_jwt` (keys at `/oauth/jwks.json`) | Met (new: signed assertions). What the document holds is unconfirmed: chatgpt.com was out of reach | same |
| ChatGPT | Or dynamic registration, once per connection; a client let go shows `invalid_client` | Met: a registered client with a connection is kept | same |
| ChatGPT | Return address `https://chatgpt.com/connector_platform_oauth_redirect` when the server sends `iss` on every answer, errors too (RFC 9207) | Met: `iss` on every answer sent back | same |
| ChatGPT | Asks for the OpenID scopes a server offers | Met: none offered; asked alone, they are passed over | same |
| ChatGPT | Workspace domain restriction: `openid`, `email`, and UserInfo with `email_verified` | Not offered: not needed to connect | same |
| ChatGPT | `readOnlyHint` and `destructiveHint` on every tool; writes need a confirmation | Met (every tool marked) | developers.openai.com/plugins/reference; developer-mode guide |
| ChatGPT | `search` and `fetch` tools, for deep research and company knowledge only | Not met: not needed in a chat; a tools change, outside this work | developers.openai.com/api/docs/mcp |
| ChatGPT | Plans: the Apps SDK preview names Business, Enterprise and Edu; set-up on the web | The owner's plan | help.openai.com/en/articles/12515353-building-with-the-apps-sdk (other help pages refused) |
| Gemini app | Streamable HTTP, protocol 2025-03-26 to 2025-11-25; a 405 on GET is fine | Met (the 2025 handshake is kept beside the current one) | developers.google.com/connected-apps/mcp/server-optimization |
| Gemini app | Token audience and `/.well-known/oauth-protected-resource` on the exact host | Met | same |
| Gemini app | Metadata at `oauth-authorization-server`, then `openid-configuration`, with path variants; the first address that answers is used | Met (new: the variants with `/mcp` answer 200, same document) | developers.google.com/connected-apps/mcp/oauth |
| Gemini app | `authorization_endpoint`, `token_endpoint`, `response_types_supported` with `code` | Met | same |
| Gemini app | A `registration_endpoint`, or a client ID and secret typed in; an identity document alone is not enough | Met (new: a client ID and secret from the studio's command line) | same; support.google.com/gemini/answer/17209137 |
| Gemini app | Return addresses `https://oauth-redirect{,-sandbox,-test}.googleusercontent.com/r/*` and `/a/*` | Met | developers.google.com/connected-apps/mcp/oauth |
| Gemini app | PKCE, response type `code`, minimal default scopes | Met | same |
| Gemini app | Refresh tokens; "avoid rotating the Refresh Token": the same one back, with a later end | Met | same |
| Gemini app | An optional `/revoke`, called when the person disconnects | Met | same |
| Gemini app | Who: personal account, 18+, US, English, History on; added on the web | The tester's account | support.google.com/gemini/answer/17209137 |
| Gemini app | Inbound 443 from Google's address ranges; `User-Agent: Google` | The host's rules must let it in | developers.google.com/connected-apps/mcp/server-optimization; …/mcp-flow |
| Gemini Enterprise | Streamable HTTP only | Met | docs.cloud.google.com/gemini/enterprise/docs/connectors/custom-mcp-server/set-up-custom-mcp-server |
| Gemini Enterprise | Authorization URL, token URL, client ID, client secret, scopes typed in; HTTP Basic by default | Met (new: client secrets, Basic or form) | same |
| Gemini Enterprise | PKCE is a checkbox | Met when ticked; refused unticked, on purpose | same |
| Gemini Enterprise | Return address `https://vertexaisearch.cloud.google.com/oauth-redirect` | Met; its refresh token is kept, since it proves itself with its secret at every refresh (the page is silent) | same |
| Gemini Enterprise | Refresh by `offline_access`, or `access_type=offline&prompt=consent` | Met: a refresh token is always given; those are passed over | same |
| Gemini Enterprise | Public-CA certificate, full chain, RSA or ECDSA P-256; not IPv6 only; domains allow-listed | The host's and the admin's steps | same |
| Gemini CLI | `httpUrl` for Streamable HTTP | Met | raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/mcp-server.md |
| Gemini CLI | Discovery from the 401's `resource_metadata`; `resource` the server's address exactly; endpoints on the issuer's origin | Met | …/packages/core/src/mcp/oauth-utils.ts |
| Gemini CLI | Registers as a public client (`none`) when given no client ID; PKCE S256; `resource` on every request | Met | …/packages/core/src/mcp/oauth-provider.ts; …/utils/oauth-flow.ts |
| Gemini CLI | Returns to `http://localhost:<free port>/oauth/callback` | Met: on a local address the port may differ | same |
| Gemini CLI | Takes a refresh token replaced or kept | Met | oauth-provider.ts |
| Gemini Code Assist | Uses the Gemini CLI's settings in VS Code; sign-in not described | As the CLI; unconfirmed | docs.cloud.google.com/gemini/docs/codeassist/use-agentic-chat-pair-programmer |
| Gemini API, Google AI Studio | The developer's code passes a token in a header; AI Studio has no remote MCP (a forum post) | Not a client's way in | ai.google.dev/gemini-api/docs/antigravity-agent; aistudio.google.com/api-reference/interactions-api |

The MCP specification of 2026-07-28 (modelcontextprotocol.io) asks the same
in the main. Two departures, both on purpose: `offline_access` is listed in the
authorization server's scopes (Gemini Enterprise asks for it; the protected
resource's list leaves it out, as the specification asks), and a refresh token
is kept, not replaced, for the Gemini app's return address and for clients that prove
themselves at every refresh (the specification asks for a new one each time of
a public client; Google asks for the same one).
