# Publisher

Puts a built static site on Cloudflare with no person in the loop: a folder of files goes up as a new version, can be looked at on an address of its own, is made live, and can be taken back to an earlier version, byte for byte.

A site is one Cloudflare Worker with static files. The lead-form function travels with it as the Worker's script.

**Nothing here has touched Cloudflare.** The module was written from Cloudflare's documentation as it stood on 4 December 2026 and is tested against a local fake written from the same pages. The section [What only a real run can show](#what-only-a-real-run-can-show) lists what that leaves open.

It does not attach a domain to a site. That is a later module; see [Not in this module](#not-in-this-module).

## Try it

Node 22 or later. No dependencies, so there is nothing to install.

```
cd publisher
npm test          # 59 tests against the local fake; no network beyond this machine, no key
npm run dry-run   # prints every call a publish of sample/site would make; no network, no key
```

## The four actions

| Action | What it does | Calls to Cloudflare |
|---|---|---|
| **publish** a folder | Copies the build into our own record, then sends it up as a new numbered version. Nothing is live yet. | File list, the files Cloudflare lacks, one new version. Before a site's first version, the Worker is created with nothing live. |
| **preview** version n | Gives the address where that version can be seen before it is live. | None: the address came back with the version. |
| **make live** version n | Sends all traffic to that version. | One. |
| **take back** | Sends all traffic to the version that was live before, or to one you name. | One, the same call as make live. If Cloudflare no longer has the old version, or refuses it, our own copy goes up again first. |

Also: **list** the versions, **status** (compares our record with what Cloudflare says is live; reads only), **verify** (fetches every file of a version from an address and compares the bytes with our copy), **export** (writes a version back to a folder from our copy).

A publish of a build that is the same as the latest version sends nothing. "The same" means the same files, rule files, script, script paths and settings: one hash, the digest, covers them all, and "byte for byte the earlier one" is that digest being equal.

Take back with no number undoes the last switch. Two in a row end where they began.

### Our own record

Cloudflare keeps versions too, but deletes old ones, so the way back never depends on it. Before anything is sent, a build is copied into a folder that is ours:

```
<state>/<site>/record.json            the versions, which one is live, the history of switches
<state>/<site>/builds/<n>/files.json  the file list of build n: path, size, type, hashes
<state>/<site>/builds/<n>/worker.js   the script that went up with it
<state>/<site>/blobs/<sha256>         each file's bytes, stored once
```

Every upload reads from that copy, and each file is checked against its hash as it is read. A damaged copy stops the run; it never becomes a version. The folder holds no key and no token. It does hold the site's files, so keep it where it survives: if it is lost, so is the way back to a version Cloudflare has deleted.

One run at a time writes a site's record; a second is refused while the first holds the lock.

## Settings

One small JSON file per site, with no key in it. A settings file that has any field named like a key (token, secret, password, api key, authorization, credential) is refused.

| Field | Meaning |
|---|---|
| `site` | Our own id for the site, and the name of its record folder. |
| `workerName` | The Worker's name on Cloudflare. Default: the site id. At most 54 characters. |
| `accountId` | The Cloudflare account, 32 hexadecimal characters. Not a secret. May come from the variable `CLOUDFLARE_ACCOUNT_ID` instead. |
| `previews` | Whether each version gets an address of its own. Default `true`. Such an address is public to whoever has it. |
| `workersDev` | Whether the live site also answers at the Worker's own `workers.dev` address. Default `false`. For a trial site that has no domain yet. |
| `compatibilityDate` | The Workers runtime date the script is written for. |
| `handler` | Path of the Worker's script, relative to the settings file. One file, an ES module with a default export, no imports. Leave it out for a site with files only: a built-in script that only hands requests to the files goes up in its place, since a version needs a script. |
| `handlerPaths` | The paths the script runs first for, like `["/api/forms/*"]`. Up to 100, each starting with `/` or `!/`. |
| `htmlHandling` | Cloudflare's `html_handling`. Default `auto-trailing-slash`. |
| `notFoundHandling` | Cloudflare's `not_found_handling`. Default `404-page`. |
| `plan` | `free` or `paid`: 20,000 or 100,000 files a version. Default `paid`. |

`sample/site.settings.json` is a working example, with `sample/site` as its build and `sample/lead-form.js` as a stand-in for the form function.

### The build folder

Any folder of static files. `_headers` and `_redirects` at its top are read as rules and sent beside the script; they are not served as files. The publisher refuses what should not be public or cannot be sent safely: links, hidden files and folders (except `.well-known`), names with characters outside letters, digits, `.`, `_`, `~` and `-`, and files over 25 MiB.

### The script and the form paths

The script runs first for the paths in `handlerPaths`. For every other address Cloudflare looks for a file first.

One thing to build the real form function to: per Cloudflare's pages, when a Worker has a script, an address that matches no file goes to the script too ("With default asset-first routing, a missing asset goes to the selected version's fetch() handler if you have a Worker script"). So the function must end by handing anything that is not its own to the files, `return env.ASSETS.fetch(request)`, or the site's not-found page is never served. The stand-in does this.

## The command line

```
publisher dry-run <folder> --settings <file> [--state <dir>] [--json]
publisher publish <folder> --settings <file> --state <dir> [--message <text>] --real
publisher preview <n>      --settings <file> --state <dir>
publisher live <n>         --settings <file> --state <dir> --real
publisher back [--to <n>]  --settings <file> --state <dir> --real
publisher list             --settings <file> --state <dir>
publisher status           --settings <file> --state <dir> --real
publisher verify <n> --url <address> --settings <file> --state <dir>
publisher export <n> <folder>        --settings <file> --state <dir>
```

A command that calls Cloudflare does nothing unless `--real` is said and the key's variable is set. Without the key it stops before anything is saved or sent.

The same as a module:

```js
import { loadSettings, connectPublisher } from './src/index.js';

const settings = await loadSettings('site.settings.json');
const publisher = connectPublisher({ settings, stateDir: '/var/lib/publisher' });
const version = await publisher.publish('/path/to/build');
console.log(version.previewUrl);
await publisher.makeLive(version.version);
await publisher.takeBack();
```

## The key

The key is read from the environment variable `CLOUDFLARE_API_TOKEN` at the moment of each call, and from nowhere else. It goes into one header of a request to Cloudflare's interface. It is never written to the record, a log line, an error or the dry run's output; the tests search all of those for it. The dry run and the commands that only read our record do not look at the variable at all.

The command line sends the key only to Cloudflare's interface, or to an address on this machine for the tests. A redirect is refused rather than followed.

Nothing in this repository sets the variable. The tests use a made-up string, new on every run.

## What a real run needs from the owner

1. **A Cloudflare API token that can do one thing.** A custom token with the single account-level permission that Cloudflare's permissions page lists as "Workers Scripts Write" (one of its two tables names it "Workers Scripts Edit"), limited to the one account, with an end date. That permission covers every call the publisher makes. Two things to know:
   - The ready-made template "Edit Cloudflare Workers" grants more than this: also Worker routes on zones, the key-value store, R2 storage, tail logs and reads of account and user details. Make a custom token instead.
   - No page shows a way to limit a token to one Worker. This token can change every Worker on the account. For a trial, an account that holds nothing else is the tightest fence.
2. **The key placed where the process that runs the publisher reads its environment**, as `CLOUDFLARE_API_TOKEN`. Not in a settings file, not on a command line, not in this repository.
3. **The account's id**, in the settings. It is not a secret.
4. **A `workers.dev` subdomain on the account**, if versions are to have preview addresses. Without one, Cloudflare gives a version no address and `preview` says so.
5. **Their yes to each deploy.** `publish` creates things on the account (the Worker the first time, and a version each time) and puts a version on a public preview address. `live` and `back` change what visitors see. None of the three is run without that yes.

## The calls, and the pages they were written from

All paths are under `https://api.cloudflare.com/client/v4/accounts/{account_id}`. `npm run dry-run` prints them in full for the sample.

| # | Call | What for | Token | Written from |
|---|---|---|---|---|
| 1 | `GET /workers/workers/{name}` | Is the Worker there? | key | API reference, Workers (beta), "Get Worker" |
| 2 | `POST /workers/workers` | Create it, with nothing live: `{name, subdomain: {enabled, previews_enabled}}` | key | API reference, Workers (beta), "Create Worker"; the Infrastructure as Code guide |
| 2a | `POST /workers/scripts/{name}/subdomain` | Only for a Worker that was there already: switch on an address the settings ask for | key | API reference, script subdomain |
| 3 | `POST /workers/scripts/{name}/assets-upload-session` | The whole file list: `{"manifest": {"/path": {"hash", "size"}}}`. Answers an upload token and the groups of files Cloudflare lacks. | key | Direct upload guide; API reference |
| 4 | `POST /workers/assets/upload?base64=true` | One request per group: a form, one field per file, named by its hash, the file as base64. The last one answers a completion token. | upload token | Direct upload guide; API reference |
| 5 | `POST /workers/workers/{name}/versions?deploy=false` | A version: the script as a module, `_headers` and `_redirects` as text modules, the completion token, the file settings. Answers the version's id and its addresses. | key | API reference, Workers (beta), "Create Worker Version"; the Infrastructure as Code guide |
| 6 | `POST /workers/scripts/{name}/deployments` | All traffic to one version: `{"strategy": "percentage", "versions": [{"percentage": 100, "version_id"}]}`. Going live and going back. | key | API reference, deployments; the rollbacks guide |
| 7 | `GET /workers/workers/{name}/versions/{id}` | Before a switch: does Cloudflare still have that version? | key | API reference, Workers (beta), "Get Version" |
| 8 | `GET /workers/scripts/{name}/deployments` | `status`: what is live? "The first deployment in the list is the latest deployment actively serving traffic." | key | API reference, deployments |

A call that may have arrived is never sent twice: creating a Worker, a version or a deployment gets one try. The others are tried up to three times after a network error or a 502 to 504. A 429 is tried again for any call.

### The pages, and their dates

All on developers.cloudflare.com, read on 4 December 2026. The date is each page's own "last modified". The pages were read through a page fetcher that relays text in short quotes, by a helper that reported them; nobody on this task opened them in a browser.

| Page | Dated | Used for |
|---|---|---|
| /workers/static-assets/direct-upload/ | 2026-11-12 | The three phases, the hash sample, groups, the 201, both tokens' one-hour life |
| /workers/platform/infrastructure-as-code/ | 2026-11-19 | Cloudflare's own sequence: create Worker, create version, deployment; the "beta" note |
| /workers/static-assets/binding/ | 2026-11-30 | `run_worker_first`, the files binding, the handling values |
| /workers/static-assets/routing/worker-script/ | 2026-11-12 | Files first by default; script first for listed paths |
| /workers/static-assets/routing/advanced/html-handling/ | 2026-11-30 | The four `html_handling` values |
| /workers/static-assets/headers/ and /redirects/ | 2026-11-12, 2026-08-25 | Each rule file "will not itself be served as a static asset" |
| /workers/configuration/multipart-upload-metadata/ | 2026-11-11 | The stable upload's settings, for comparison |
| /workers/versions-and-deployments/ | 2026-11-28 | What a version holds; 30 days, the 100 most recent |
| /workers/versions-and-deployments/rollbacks/ | 2026-11-19 | What a rollback is, and what blocks one |
| /workers/versions-and-deployments/version-urls/ | 2026-11-19 | A version's own address |
| /workers/versions-and-deployments/deployment-management/ | 2026-11-12 | "the last 100 uploaded versions" |
| /workers/versions-and-deployments/gradual-deployments/ and /version-skew/ | 2026-11-30, 2026-11-12 | A switch takes "up to a few seconds"; a missing file goes to the script |
| /workers/platform/limits/ | 2026-11-25 | 25 MiB a file; 20,000 or 100,000 files; retention |
| /workers/configuration/routing/workers-dev/ | 2026-11-06 | Worker names; the `workers.dev` address |
| /workers/configuration/routing/custom-domains/ | 2026-11-12 | Only to know what this module leaves out |
| /fundamentals/api/reference/permissions/, /get-started/create-token/, /get-started/account-owned-tokens/, /reference/template/ | 2026-11-26, 2026-11-06, 2026-10-23, 2026-04-20 | The narrowest key |
| API reference: Workers (beta) create and get Worker, create and get version; scripts: assets upload session, assets upload, subdomain, deployments (create, list, get, delete), versions (create, list, get), script upload | no date printed | Paths, fields, permissions |

Four reference pages came back cut off, so their ends were not read: "Create Worker Version" (beta) before its answer, "Upload Version" before its example, "Upload Worker" inside its settings, and the scripts overview. What the publisher needs from the first of these, the version's `id` and `urls`, was read from the version model on a neighbouring page.

## Where the plan and the pages differ

The plan is `reports/plan.md` in the project's files, section 4 and step 2 of section 8. Its Cloudflare claims that this module rests on, checked one by one:

| The plan says | The pages say | What the module does |
|---|---|---|
| "three documented calls: list the files, upload them, attach them", the third being `PUT /workers/scripts/{name}` | The first two are as the plan has them. The third is wrong for this purpose: "The Script upload API creates a version and deploys it." Used as the plan lists it, every publish would be live at once, with no preview first. A version that is not live needs another call: "The Version upload API creates a version without deploying it." | Uses a call that creates a version without deploying it, and a separate one to deploy. |
| "I found no plain call for the way back, only the command-line tool and the dashboard" | There is no call named rollback: the deployment calls are list, create, get, delete. But the rollbacks guide says what one is: "A rollback creates a new deployment set to 100% of traffic for the selected version", and the call that creates a deployment has a `force` setting described with "rolling back to an older version". | Takes back with the same call as make live, naming the earlier version. The plan's fallback, uploading the earlier build again, is kept for when Cloudflare has deleted or refuses the version. No page says this in terms of the call itself, so a real run must prove it. |
| "built-in preview addresses" | They are now called Version URLs ("previously called preview URLs"). They exist only if the account has a `workers.dev` subdomain and the switch is on for the Worker; with no setting they follow the `workers.dev` switch, so a site with that off has none. The form is `<version-prefix>-<worker-name>.<subdomain>.workers.dev`, and no page says what the prefix is. They are public, as the plan says. | Switches version addresses on in so many words when it creates the Worker, and reads each address from Cloudflare's answer. It never builds one. |
| "rollback over the last 100 versions"; "Cloudflare may delete versions older than 30 days" | Borne out, more exactly: kept 30 days, then deleted unless among the 100 most recent or deployed; and "You can only deploy ... or roll back to the 100 most recent versions". | Keeps a copy of every build and sends it again when needed, as the plan asks. |
| "a script runs only for the paths we name" | Half right. The script runs first for the named paths. But with a script present, an address that matches no file also goes to it. | The stand-in hands such requests to the files. The real form function must do the same. |
| "500 Workers and 100,000 files a version on a paid account"; 25 MiB a file | Borne out. | Checks both before sending. |
| "a Cloudflare key that may only edit Workers" | One account-level permission covers every call. It cannot be limited to one Worker, and the ready-made template is broader. | See [What a real run needs from the owner](#what-a-real-run-needs-from-the-owner). |

One more thing the plan does not mention. Cloudflare's own worked example of this sequence, in its Infrastructure as Code guide, uses the newer JSON calls under `/workers/workers`, and marks them: "This API is in beta. See the multipart/form-data API below for the stable API." Of the older one it says "The above API is recommended for direct management of versions and deployments". The module uses the beta calls for creating the Worker and the version, for two reasons: the documented answer carries the version's addresses, which the stable call's does not; and the stable call's reference page lists no field for the uploaded files, though two guides say it takes one. The deployment call is the stable one. If the beta calls change, the change is in one file, `src/cloudflare-client.js`, and in `versionBody` in `src/upload.js`.

Not checked here, since this module does not rest on them: the plan's claims about Pages, prices, Workers for Platforms, Cloudflare for SaaS, the MCP handler, Turnstile and email.

The pages disagree with themselves in three places. The guide says a file hash has 32 hexadecimal characters; its own example shows 26. The guide says the last upload answers 201; the reference lists only 200. The guide's example answer has `"errors": null`; the reference types it as a list. The client takes all of these.

## What only a real run can show

The fake is written from the pages, so it can only agree with them. These are the things no page settles, or that the pages only imply:

**The upload**
- That each file is a form field named by its hash, with the file's type on the part. The guide shows no form; this is read from its sample script.
- That the hash is what the guide's sample computes: SHA-256 over the file as base64 followed by its extension, cut to 32 characters. The prose names no method. Whether Cloudflare checks it at all is not stated.
- What an upload answers before the last group. The client treats any answer without a token as "more to send".
- Whether the Worker must exist before its file list is registered. The publisher creates it first, as Cloudflare's example does.
- How Cloudflare wants paths with other characters written. The publisher refuses such paths.

**The Worker and the version**
- What "no such Worker" and "no such version" look like. The client expects 404. Anything else stops the run with Cloudflare's own words; it does no harm.
- What creating a Worker answers when the name is taken.
- The defaults of the two address switches and of `deploy`. The publisher states all three, so it does not depend on them.
- That the version's answer carries `urls`, filled, when version addresses are on, and what they look like.
- That a version made this way serves its files on its own address.
- That `_headers` and `_redirects` sent as text modules take effect.
- That the beta calls still stand as documented.

**Going live and going back**
- That a deployment naming an earlier version is accepted as the way back, and what blocks it. The rollbacks guide lists blocks that do not apply to a site of files and one script. `--force` sends the documented `force=true` if one does.
- What Cloudflare answers for a version outside the 100 most recent. The publisher treats a 400, 404, 409 or 422 on the switch as "send our copy again", once.
- How long a switch takes. The pages say "up to a few seconds". `verify` straight after a switch may see the old version.

**The site as visitors get it**
- Whether the bytes arrive unchanged. Settings on a zone can rewrite pages on the way out, which would make `verify` fail on a custom domain while the upload was right.
- The exact redirects behind each `html_handling` value. `verify` asks for each page at the address the setting implies and follows redirects.
- How Cloudflare matches `handlerPaths`. The pages give a star for deep matching and `!` for exceptions, and no more.
- Whether Cloudflare's bot check on `workers.dev` lets `verify` through. It sends a descriptive user agent, since the default ones of libraries may be refused.

**The key**
- If the key is supplied by a proxy that adds it to every request to Cloudflare's interface, rather than by the variable, check the upload call first: it must carry the upload token, not the key, and a proxy that overwrites the header would break it.

### A first real run

On a throwaway Worker, with `"workersDev": true` so that there is an address to check before any domain exists, and with the owner's yes to each step that deploys:

1. `dry-run`, and read the calls.
2. `publish`. This is where most of the list above is settled: the lookup's answer, the creation, the file list, the uploads, the version and its addresses.
3. Open the preview address.
4. `live 1`, then `verify 1 --url` with the `workers.dev` address that `live` printed.
5. Publish a changed folder, `live 2`, `back`, and `verify 1` again. That is step 2 of the plan, proven.
6. `status`. Then delete the Worker in the dashboard.

## The local fake

`test/fake-cloudflare.js` is a real HTTP server on this machine that speaks the calls above, so the publisher's client talks to it as it would to Cloudflare. Where a page states a rule, the fake enforces it, and is stricter than Cloudflare may be: it refuses unknown fields, wrong hashes and sizes, files outside their group, tokens older than an hour, a completion token used twice or for another Worker, percentages that do not total 100. `test/fake.test.js` sends it what the pages rule out and expects each refusal.

It also plays Cloudflare's edge: `siteFetch()` answers a site's addresses from what was uploaded, running the uploaded script where the settings say so.

Where the pages are silent the fake had to pick. Each pick is marked `UNDOCUMENTED` in its source, and each is in the list above:

- the status and code of a refused key, a missing Worker, a missing version, a taken name;
- that it checks a file's hash and size at all;
- a bare answer, 200 with no result, to an upload that leaves files outstanding;
- that the Worker must exist before a file list is registered;
- both address switches default to on, the less safe answer, so that a publisher which forgot to say "off" would fail the tests;
- a version's address starts with the first eight characters of its id;
- a version outside the deployable window is refused with a 400;
- the redirects behind `html_handling`, and the glob matching of script paths.

## The tests

`npm test` runs 59 tests in eight files:

| File | What it holds |
|---|---|
| `round-trip.test.js` | A build goes up, a second replaces it, and the site comes back: every address answers with the same status, type and bytes as before, and as the files on disk. |
| `way-back.test.js` | The way back when Cloudflare has deleted the version, deleted its files too, or will not deploy it; a damaged copy; a publish that was cut off. |
| `upload.test.js` | The hash against the guide's sample, the order of calls, groups, files Cloudflare has already, rule files, answers without a token, tokens that run out, what is and is not tried again. |
| `worker.test.js` | The Worker is created with nothing live; which addresses answer; the form script runs for its paths and for no file. |
| `key.test.js` | No key, a wrong key; the key in no file, log, error or output; the dry run reads none. |
| `cli.test.js` | The dry run's output, the guard words, and up and back through the commands alone. |
| `build.test.js` | What a build folder and a settings file may hold. |
| `fake.test.js` | The fake refuses what the pages rule out. |

## Not in this module

- **Attaching a domain.** A live version is reachable at a custom domain attached to the Worker, or at its `workers.dev` address if that is on. With neither, "live" is true at Cloudflare and visible nowhere. Cloudflare documents `PUT /workers/domains` for the first, which needs the domain to be a zone on the same account.
- **Deleting** a Worker or old versions.
- **Gradual switches** between two versions. `status` reports one if someone made it by hand, as not in step.
- **Workers for Platforms**, the plan's later stage. The plan expects the same upload calls under another path; that was not read here.
- **The real form function.** `sample/lead-form.js` stores nothing and sends nothing.
