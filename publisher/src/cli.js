// The command line. run() takes its arguments, environment and output from
// the caller, so the tests can drive it without a child process.

import { resolve } from 'node:path';
import { loadSettings } from './settings.js';
import { planPublish, formatPlan } from './dry-run.js';
import { connectPublisher } from './index.js';
import { REAL_API_BASE, keyMayGoTo } from './cloudflare-client.js';
import { scrub, readKey, secretsOf, TOKEN_VARIABLE } from './redact.js';
import { DRAFT_PREVIEW_FLAG, BUILD_JSON, readBuildJson } from './draft.js';
import { readFile } from 'node:fs/promises';
import { connectStoreToken, connectStoreJobs } from './index.js';
import { ADMIN_TOKEN_VARIABLE, adminMayGoTo, adminSecretsOf, readAdminToken } from './lead-store-admin.js';
import { checkStoreSite } from './store-token.js';
import { OFFERS_DIFFER_FLAG, offersOfBuild } from './offers.js';

const HELP = `publisher: puts a built static site on Cloudflare, as a Worker with static files.

  publisher dry-run <folder> --settings <file> [--state <dir>] [--json] [${DRAFT_PREVIEW_FLAG}]
      Print every call a publish of this folder would make. No network, no key.

  publisher publish <folder> --settings <file> --state <dir> [--message <text>] [${DRAFT_PREVIEW_FLAG}] --real
      Send the folder up as a new version. It is not live yet.
      A build that is a draft is refused, here and by dry-run: build.json
      beside the folder says so, or a page, or a file a browser shows as XML
      (a drawing, a feed), carries the draft strip. So is a build whose
      build.json cannot be read, one with an XML file the check cannot vouch
      for, one with a page or drawing whose frame holds a page written into
      it (srcdoc) or one from a data: or javascript: address, and one whose
      _headers file sets a Content-Type a browser could show as a page,
      takes it away, or sets Content-Encoding.
      ${DRAFT_PREVIEW_FLAG} says that the draft is wanted up for a look: it
      goes up as a version that can be looked at and can never be made live.
      Said for a build that is no draft, the word is refused.
  publisher preview <n> --settings <file> --state <dir>
      Print the address where version n can be seen before it is live.
  publisher live <n> --settings <file> --state <dir> [--form-without-token] [${OFFERS_DIFFER_FLAG}] [--store-url <address>] --real
      Make version n the live site. For a site with a lead store it stops if
      the version's form has no token for the store, and so could keep no
      enquiry; --form-without-token says to go live all the same. It also
      reads the store's list of the site's offers, and stops while it differs
      from the offers the version's build named, naming each one;
      ${OFFERS_DIFFER_FLAG} says to go live all the same. The store is read
      as store-token reaches it, --store-url too.
      A version that is a draft is refused, and no word changes that.
  publisher store-token --settings <file> --state <dir> [--store-site <file>] [--store-url <address>] --real
      For a site with a lead store, after its first publish: add the site to
      the lead store if the store does not have it (--store-site <file> holds
      its settings there: name, origin, notify_to and the rest), make the
      site's write token by the store's own rule, and set that token at
      Cloudflare as the Worker's secret, in a new version that is not live.
      The token is shown to nobody and written nowhere. "live" then picks it
      up.
      The store is reached through its own database, the one its live
      version reads, with Cloudflare's key and no other: its admin interface
      has no address. --store-url names a store run on this machine instead
      (an address on this machine and nowhere else); its admin token is then
      read from the environment variable ${ADMIN_TOKEN_VARIABLE}.
      Run again, it changes nothing once the token is set, and it first
      settles what a run that was cut off left behind.
  publisher store-admin <job> --settings <file> --real
      The lead store's other admin jobs, on Cloudflare, where its admin
      interface has no address: reached through its own database, as
      store-token reaches it, with Cloudflare's key and no other. The
      settings are those of any site that uses the store. No record is kept.
        overview                         counts over all sites, and for each
                                         site the leads that nobody was told
                                         of; no word of a lead
        site <id>                        a site's settings
        change-site <id> --changes <file> [--notices-follow]
                                         change a site's settings: the file
                                         holds the fields to change, as the
                                         store keeps them (name, origin,
                                         notify_to, retention_days, limits,
                                         crm); the others keep their values.
                                         The offers come from the build:
                                         set-offers. Notices that wait follow
                                         new addresses, and the leads already
                                         kept get a new keeping time, as the
                                         admin interface does. Stopped on the
                                         way, the same command finishes it.
                                         --notices-follow puts in line the
                                         notices of leads that nobody was
                                         told of and that have none, where
                                         the answer counts such leads
        leads <id> [--limit <n>] [--before <cursor>]
                                         a site's leads, newest first, with
                                         what people wrote: printed here,
                                         nowhere else. "next" is the cursor
                                         of the page after
        unannounced <id> [--limit <n>]   those that nobody was told of, with
                                         why, the longest wait first
        seen <id> <lead-id>...           those leads, read: off that list
        retry-failed [--site <id>]       given-up notices back in line
        tokens <id>                      a site's tokens, by id
        withdraw-token <id> <token-id>   withdraw one
        erase <id> --email <address>     all the site holds of one person.
                                         --email - reads the address from
                                         what is typed next, so that it is
                                         not kept in the shell's history
        delete-site <id> --confirm <id>  the site, its leads and its tokens
        set-offers <id> <folder>         the site's offers, as the build in
                                         the folder names them (build.json
                                         beside it), put in place of the
                                         store's list. The settings must be
                                         that site's own
      A job that stops on the way says so; the same command run again
      finishes it.
  publisher back [--to <n>] --settings <file> --state <dir> [--store-url <address>] --real
      Take the live site back to the version before, or to version n.
      Never to a version that is a draft. To a version that was live before
      it needs no word, also if that version's form has no token for the
      lead store: it says so and goes back. To a version that was never live
      it stops as "live" does, the lead store's offers too, and takes no word
      to go on: "live" has them. --store-url as for "live".
  publisher list --settings <file> --state <dir>
      List the versions, and which one is live.
  publisher status --settings <file> --state <dir> --real
      Compare our record with what Cloudflare says is live. It changes nothing
      at Cloudflare; a switch that was cut off is settled in our record.
  publisher verify <n> --url <address> --settings <file> --state <dir>
      Fetch every file of version n from the address and compare the bytes.
  publisher export <n> <folder> --settings <file> --state <dir>
      Write version n back to a folder from our own copy.

--real means: call Cloudflare's real interface. The key is read from the
environment variable ${TOKEN_VARIABLE} and from nowhere else.

--api-base http://127.0.0.1:<port>/client/v4 takes the place of --real, for
tests only: the calls go to a stand-in on this machine. No other address is
taken, since the key must go to Cloudflare's interface or nowhere.

A publish stops at a Worker of the settings' name that this site's record did
not create. "adoptWorker": true in the settings says that it is this site's.`;

const FLAGS_WITH_VALUE = new Set(['--settings', '--state', '--message', '--to', '--url', '--api-base', '--store-url', '--store-site', '--site', '--limit', '--email', '--confirm', '--before', '--changes']);
// The words of the store's admin jobs, which no other command takes.
const JOB_OPTIONS = ['site', 'limit', 'email', 'confirm', 'before', 'changes', 'notices-follow'];
const JOBS = ['overview', 'site', 'change-site', 'leads', 'unannounced', 'seen', 'retry-failed', 'tokens', 'withdraw-token', 'erase', 'delete-site', 'set-offers'];
const FLAGS = new Set(['--real', '--json', '--force', '--help', '--form-without-token', '--notices-follow', OFFERS_DIFFER_FLAG, DRAFT_PREVIEW_FLAG]);
const DRAFT_PREVIEW = DRAFT_PREVIEW_FLAG.slice(2);

function parse(argv) {
  const positional = [];
  const options = {};
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at];
    if (FLAGS_WITH_VALUE.has(word)) {
      if (at + 1 >= argv.length) throw new Error(`${word} needs a value`);
      options[word.slice(2)] = argv[(at += 1)];
    } else if (FLAGS.has(word)) {
      options[word.slice(2)] = true;
    } else if (word.startsWith('--')) {
      throw new Error(`Unknown option ${word}`);
    } else {
      positional.push(word);
    }
  }
  return { positional, options };
}

function wholeNumber(text, what) {
  if (!/^[1-9]\d*$/.test(text ?? '')) throw new Error(`${what} must be a version number, like 3`);
  return Number(text);
}

// Which address the calls go to. Cloudflare's real one needs --real said in so
// many words. Another one is taken only on this machine, for the tests' fake:
// the key must never travel to a host that is not Cloudflare's.
function apiBaseFor(options) {
  const other = options['api-base'];
  if (other !== undefined) {
    if (!keyMayGoTo(other) || !other.startsWith('http:')) {
      throw new Error('--api-base takes only an address on this machine (http://127.0.0.1:...), for tests');
    }
    return other;
  }
  if (!options.real) {
    throw new Error('This command calls Cloudflare. Add --real to mean it, or use "dry-run" to see the calls first.');
  }
  return REAL_API_BASE;
}

// What is typed after the command, for "store-admin erase --email -": the
// address of a person is then read here and kept out of the shell's history.
async function readInput() {
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 2000) break;
  }
  return text;
}

export async function run(argv, { env = process.env, out = (text) => process.stdout.write(`${text}\n`), err = (text) => process.stderr.write(`${text}\n`), fetch = globalThis.fetch, input = readInput } = {}) {
  // The key is looked at only by commands that call Cloudflare; the dry run
  // and the commands that read our own record never touch the variable.
  const secrets = [];
  const say = (text) => out(scrub(text, secrets));
  try {
    const { positional, options } = parse(argv);
    const [command, ...rest] = positional;
    if (!command || options.help || command === 'help') {
      say(HELP);
      return command || options.help ? 0 : 2;
    }
    // The word for a draft's preview belongs to the two commands that take a
    // build folder. Anywhere else it is refused, not passed over: said beside
    // "live" or "back" it must not look as if it had been heard.
    if (options[DRAFT_PREVIEW] && command !== 'publish' && command !== 'dry-run') {
      throw new Error(`${DRAFT_PREVIEW_FLAG} goes with "publish" and "dry-run" only: it puts a draft up for a look. No word makes a draft live.`);
    }
    // The word for going live without the lead store's token belongs to
    // "live". Beside "back" it must not look as if it had been heard: the way
    // back needs no word, and "back --to" a version that was never live takes
    // none.
    if (options['form-without-token'] && command !== 'live') {
      throw new Error(
        '--form-without-token goes with "live" only. "back" needs no word to go back to a version that was live before, and takes none for a version that was never live: use "live <n> --form-without-token" for that.',
      );
    }
    // So does the word for going live while the version's offers and the lead
    // store's list of them differ: "back" does not compare them.
    if (options['offers-differ'] && command !== 'live') {
      throw new Error(`${OFFERS_DIFFER_FLAG} goes with "live" only: no other command holds a version's offers to the lead store's list of them.`);
    }
    // The lead store's address and a site's settings there belong to the one
    // command that adds a site to the store and sets its token.
    if (options['store-site'] !== undefined && command !== 'store-token') {
      throw new Error('--store-site goes with "store-token" only: no other command adds a site to the lead store.');
    }
    if (options['store-url'] !== undefined && !['store-token', 'live', 'back'].includes(command)) {
      throw new Error('--store-url goes with "store-token", "live" and "back" only: no other command reaches a lead store run on this machine.');
    }
    for (const name of JOB_OPTIONS) {
      if (options[name] !== undefined && command !== 'store-admin') throw new Error(`--${name} goes with "store-admin" only.`);
    }
    if (!options.settings) throw new Error('--settings <file> is needed');
    const settings = await loadSettings(resolve(options.settings), { env });

    if (command === 'store-admin') {
      const [job, ...words] = rest;
      if (!JOBS.includes(job)) throw new Error(`store-admin needs a job: ${JOBS.join(', ')}. Run "publisher help".`);
      if (!settings.leadStore?.service) throw new Error('store-admin needs the settings of a site that uses the lead store: "leadStore" names the store\'s Worker there.');
      const id = () => {
        if (!words[0]) throw new Error(`store-admin ${job} needs the site's id`);
        return words[0];
      };
      const allowed = { 'retry-failed': ['site'], 'change-site': ['changes', 'notices-follow'], leads: ['limit', 'before'], unannounced: ['limit'], erase: ['email'], 'delete-site': ['confirm'] }[job] ?? [];
      for (const name of JOB_OPTIONS) {
        if (options[name] !== undefined && !allowed.includes(name)) throw new Error(`--${name} does not go with "store-admin ${job}".`);
      }
      const most = { overview: 0, 'retry-failed': 0, site: 1, 'change-site': 1, leads: 1, unannounced: 1, tokens: 1, erase: 1, 'delete-site': 1, 'withdraw-token': 2, 'set-offers': 2, seen: 501 }[job];
      if (words.length > most) throw new Error(`store-admin ${job} takes ${most === 0 ? 'no word' : 'fewer words'} after it: "${words.slice(most).join(' ')}" is one too many.`);
      if (options.limit !== undefined && (!/^[1-9]\d{0,2}$/.test(options.limit) || Number(options.limit) > 500)) throw new Error('--limit is a whole number from 1 to 500');
      let changes = null;
      if (job === 'change-site') {
        if (options.changes === undefined) throw new Error('store-admin change-site needs --changes <file>: the fields of the site\'s settings to change, as one JSON object. Nothing was sent.');
        try {
          changes = JSON.parse(await readFile(resolve(options.changes), 'utf8'));
        } catch (error) {
          throw new Error(`Could not read the settings to change "${options.changes}" as JSON, so nothing was sent: ${error.message}`);
        }
      }
      const apiBase = apiBaseFor(options);
      secrets.push(env[TOKEN_VARIABLE]);
      const key = readKey(env);
      if (key === null) throw new Error(`The environment variable ${TOKEN_VARIABLE} is not set, so nothing was sent`);
      secrets.push(key);
      // The admin token is never read here; its variable is blanked from what
      // is printed in case it was typed where it does not belong.
      secrets.push(...adminSecretsOf(env));
      // set-offers reads the build's list before anything is sent: it is the
      // site's own list, so the settings must be that site's.
      let buildOffers = null;
      if (job === 'set-offers') {
        if (!words[1]) throw new Error('store-admin set-offers needs the site\'s id and the folder of its build, as "publish" is given it');
        if (words[0] !== settings.site) throw new Error(`store-admin set-offers puts a site's own offers in place, so it takes the settings of that site: these are of site "${settings.site}", not "${words[0]}". Nothing was sent.`);
        const said = await readBuildJson(resolve(words[1]));
        if (said.word === 'unreadable') throw new Error(`${BUILD_JSON} beside the folder ${said.why}, so the site's offers cannot be told. Nothing was sent.`);
        // A draft is never made live, so its list is no live form's: put in
        // place, it could take away an offer that the live site's forms send.
        if (said.word === 'draft') throw new Error('The folder holds a draft, which is never made live, so its offers are no live form\'s. Name the build of the version that is live, or that is to go live next. Nothing was sent.');
        buildOffers = offersOfBuild(said.offers);
        if (buildOffers === null) throw new Error(`The build names no offers (no list of them in ${BUILD_JSON} beside the folder), so there is nothing to put in place. Build the site with the generator. Nothing was sent.`);
      }
      const jobs = connectStoreJobs({ settings, apiBase, env, fetch });
      const answer = await {
        overview: () => jobs.overview(),
        site: () => jobs.site(id()),
        'change-site': () => jobs.changeSite(id(), changes, { noticesFollow: Boolean(options['notices-follow']) }),
        leads: () => jobs.leads(id(), { limit: options.limit === undefined ? 50 : Number(options.limit), before: options.before ?? '' }),
        unannounced: () => jobs.unannounced(id(), { limit: options.limit === undefined ? 50 : Number(options.limit) }),
        seen: () => {
          if (words.length < 2) throw new Error('store-admin seen needs the site\'s id and the ids of the leads that were read');
          return jobs.seen(id(), words.slice(1));
        },
        'retry-failed': () => jobs.retryFailed(options.site ?? null),
        tokens: () => jobs.tokens(id()),
        'withdraw-token': () => {
          if (!words[1]) throw new Error('store-admin withdraw-token needs the site\'s id and the token\'s id');
          return jobs.withdrawToken(id(), words[1]);
        },
        erase: () => {
          if (options.email === undefined) throw new Error('store-admin erase needs --email <the address whose leads go>, or --email - to type it after the command');
          return (async () => jobs.erase(id(), options.email === '-' ? String(await input()).split(/\r?\n/)[0] : options.email))();
        },
        'delete-site': () => jobs.deleteSite(id(), { confirm: options.confirm }),
        'set-offers': () => jobs.setOffers(id(), buildOffers),
      }[job]();
      say(JSON.stringify(answer, null, 2));
      return 0;
    }

    if (command === 'dry-run') {
      if (!rest[0]) throw new Error('dry-run needs the folder of the build');
      const plan = await planPublish({
        buildDir: resolve(rest[0]),
        settings,
        stateDir: options.state ? resolve(options.state) : null,
        message: options.message ?? '',
        draftForPreview: Boolean(options[DRAFT_PREVIEW]),
      });
      say(options.json ? JSON.stringify(plan, null, 2) : formatPlan(plan));
      return 0;
    }

    if (!options.state) throw new Error('--state <dir> is needed: the folder of the publisher\'s own record');
    const stateDir = resolve(options.state);
    const known = ['publish', 'preview', 'live', 'back', 'list', 'status', 'verify', 'export', 'store-token'];
    if (!known.includes(command)) throw new Error(`Unknown command "${command}". Run "publisher help".`);
    const local = ['preview', 'list', 'verify', 'export'].includes(command);
    let apiBase = REAL_API_BASE;
    if (!local) {
      apiBase = apiBaseFor(options);
      // Blanked from every line this command prints: the variable as it
      // stands, before it is even checked, and the key as it is used.
      secrets.push(env[TOKEN_VARIABLE]);
      const key = readKey(env);
      if (key === null) {
        throw new Error(`The environment variable ${TOKEN_VARIABLE} is not set, so nothing was sent and nothing was saved`);
      }
      secrets.push(key);
    }
    // A store run on this machine, for "store-token" and for the look at the
    // store's offers that "live" takes. With no --store-url the store is
    // reached through its own database, with Cloudflare's key alone.
    const storeUrl = options['store-url'] ?? null;
    if (['store-token', 'live', 'back'].includes(command)) {
      // The store's admin token is blanked from every line as Cloudflare's
      // key is: as it stands in the variable, and as it is used. Without
      // --store-url it is never sent, and its variable is read only to blank it.
      secrets.push(...adminSecretsOf(env));
      if (storeUrl !== null) {
        if (!adminMayGoTo(storeUrl, { not: [apiBase] })) {
          throw new Error(
            '--store-url names a lead store run on this machine (http://127.0.0.1, localhost or [::1], with no name, password or query in it, and not where this run\'s calls to Cloudflare go), and nothing else: the admin token goes nowhere but there. ' +
              'A store on Cloudflare has no address for its admin interface: leave --store-url out, and the step reaches the store through its own database, with Cloudflare\'s key.',
          );
        }
        if (readAdminToken(env) === null) {
          throw new Error(`The environment variable ${ADMIN_TOKEN_VARIABLE} is not set, so nothing was sent and nothing was saved. It is used only with --store-url, for a store on this machine.`);
        }
      }
    }
    if (command === 'store-token') {
      let siteSettings = null;
      if (options['store-site'] !== undefined) {
        try {
          siteSettings = JSON.parse(await readFile(resolve(options['store-site']), 'utf8'));
        } catch (error) {
          throw new Error(`Could not read the site's settings for the lead store "${options['store-site']}": ${error.message}`);
        }
        checkStoreSite(siteSettings);
      }
      const step = connectStoreToken({ settings, stateDir, apiBase, storeUrl, env, fetch, log: (text) => err(scrub(text, secrets)) });
      say(JSON.stringify(await step.run({ siteSettings }), null, 2));
      return 0;
    }
    const publisher = connectPublisher({
      settings,
      stateDir,
      apiBase,
      ...((command === 'live' || command === 'back') && storeUrl !== null ? { storeUrl } : {}),
      // A command that only reads our record gets no environment at all.
      env: local ? {} : env,
      fetch,
      log: (text) => err(scrub(text, secrets)),
    });
    const print = (value) => say(JSON.stringify(value, null, 2));

    switch (command) {
      case 'publish':
        if (!rest[0]) throw new Error('publish needs the folder of the build');
        print(await publisher.publish(resolve(rest[0]), { message: options.message ?? '', draftForPreview: Boolean(options[DRAFT_PREVIEW]) }));
        return 0;
      case 'preview':
        say(await publisher.previewUrl(wholeNumber(rest[0], 'preview <n>')));
        return 0;
      case 'live':
        print(
          await publisher.makeLive(wholeNumber(rest[0], 'live <n>'), {
            message: options.message ?? '',
            force: Boolean(options.force),
            withoutToken: Boolean(options['form-without-token']),
            offersDiffer: Boolean(options['offers-differ']),
          }),
        );
        return 0;
      case 'back':
        print(
          await publisher.takeBack({
            to: options.to === undefined ? null : wholeNumber(options.to, '--to <n>'),
            message: options.message ?? '',
            force: Boolean(options.force),
          }),
        );
        return 0;
      case 'list':
        print(await publisher.listVersions());
        return 0;
      case 'status':
        print(await publisher.status());
        return 0;
      case 'verify': {
        if (!options.url) throw new Error('verify needs --url <address>');
        const result = await publisher.verify(wholeNumber(rest[0], 'verify <n>'), { baseUrl: options.url, fetch });
        print(result);
        return result.ok ? 0 : 1;
      }
      case 'export':
        if (!rest[1]) throw new Error('export needs a version number and a folder');
        print(await publisher.exportBuild(wholeNumber(rest[0], 'export <n>'), resolve(rest[1])));
        return 0;
      default:
        throw new Error(`Unknown command "${command}"`);
    }
  } catch (error) {
    // A refusal may repeat what was typed, and a key is sometimes typed where
    // it does not belong. So the variable is looked at here, for blanking
    // only, whatever the command was.
    err(scrub(`publisher: ${error.message}`, [...secrets, ...secretsOf(env), ...adminSecretsOf(env)]));
    return 1;
  }
}
