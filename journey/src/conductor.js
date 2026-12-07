// The journey: one client carried from a paid sign-up to a live site, part by part, with
// nobody typing a command between the parts. Each part keeps working as it did alone; this
// module only hands one part's record to the next, at each seam:
//
//   sign-up            a paid account with an empty site            (signup/)
//      │  seam 1: the account opens a brief, its holder as the decision-maker
//   brief by chat      the client's own assistant takes the brief  (brief-chat/)
//      │  seam 2: a ready brief and the studio's words become a site folder
//   the review         round 1 shows every direction; the decision-maker chooses or approves
//      │  seam 3: an outcome goes into the brief; a next round, or approval   (review/)
//   site control       the approved site, seeded and made live      (mcp-server/, publisher/)
//      │  seam 4: going live starts the monthly fee                 (signup/ again)
//      │          and routes the client's own host names to it, both with and without www.
//   the client         changes the site by talking to their assistant, through site control
//
// tick() does whatever is due, for every client, and nothing else: it is meant to run on a
// timer, like the sign-up module's own. Each step is written down in the client's record
// before the next begins, and each is safe to run again, so a tick that stops half-way is
// finished by the next one.
//
// A client who names their old site in the brief (its address, company.current_site) has it
// read once, at seam 2 (oldSite.read, which the host gives: the old-site module's reader, or a
// stand-in). What it says goes into the site folder as words nobody at the client has said
// yet: the review lists each, with the page it came from, to confirm, correct or drop, and a
// build to publish stops while any waits. Its pages are carried as the client chose
// (oldSite.keep), and every old address gets its permanent redirect, checked against the new
// site before round 1 and again, on the approved site, before it goes live.
//
// The live site answers on its own host and that host's twin. The old site's hosts (the
// address the brief gives, and any other domain its home page redirected to) are routed only
// once a person says they are the client's own: the decision-maker on the review screen, where
// each is a fact to confirm or drop, or the team (confirmHosts). A host that our records give
// to another client's site is never routed to this one, whoever confirmed it (hosts.js).
//
// Mail to the client goes through `mail`, a function the host gives: no mail service is
// chosen yet, so this module only says what it would send, and to which address.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sitesToStart, siteStarted, wentLive, standingOf, briefNotOpenedFor } from '../../signup/src/app.js';
import { createIntake, exportBriefs } from '../../brief-chat/src/intake.js';
import { writeSite } from '../../brief-chat/src/site-folder.js';
import { buildReview } from '../../review/build.js';
import { applyOutcome, applySettingsFacts, cannotBuildLeft } from '../../review/next-round.js';
import { STUDIO, goLive } from '../../mcp-server/src/admin.js';
import { draftFacts } from '../../old-site/src/facts.js';
import { foldIntoSite, mapIntoSite } from '../../old-site/src/into-site.js';
import { HOST_FACT_PREFIX, bare, norm, checkProof, hostFact, hostsPlan, hostsToConfirm, proofAsk, proofRecord, usable } from './hosts.js';

// The decision-maker's job, as the brief is opened. The account holder is the one person we
// know of at that moment; the interview asks their real job (question 2), and they can invite
// others and hand the decision on from there.
export const ACCOUNT_HOLDER = 'Account holder';

// Site control's ids are lower-case letters, digits and hyphens, and sign-up's are not; each
// is derived from the sign-up's id, so the same client always lands on the same site.
const derived = (prefix, id) => `${prefix}-${crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 16)}`;
export const siteControlIds = (signupSite, signupAccount) => ({ site: derived('site', signupSite), account: derived('acct', signupAccount) });

const STATES = ['brief', 'words', 'review', 'going_live', 'live'];
// A day, from sign-up's seconds, as the client reads it: "31 March 2027".
const day = (seconds) => new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
// What the client's assistant tells them when a change is refused (site control's tools).
const pauseReason = (s) => [
  'Changes to this site are paused, because the payments for it stopped.',
  s.site_down_at ? `The site stays up as it is until ${day(s.site_down_at)}.` : 'The site stays up as it is.',
  'Once the payment is settled, changes work again; the account page shows what is due.',
].join(' ');
// Sign-up's answers to "this site went live" that need no second asking.
const FEE_RUNS = new Set(['fee_started', 'fee_already_running']);
const SETTLED = new Set([...FEE_RUNS, 'subscription_ended', 'not_in_a_trial', 'no_subscription']);

export function createConductor({
  dataDir,                 // this module's own folder: one record per client, and each client's site folder
  signup,                  // { env }: the sign-up Worker's bindings (its database)
  brief,                   // { store, address, today, testData }: the brief interview's store, its public address
  review,                  // { fetch, adminToken, address }: the review store, as a fetch; its screen's address
  siteControl,             // { server, check }: site control, and the check a site passes before it goes live
  words,                   // async (record, brief) => the studio's words for the site, or null while they are being written
  mail = async () => {},   // async ({ to, subject, text }): what would be mailed to the client
  // The client's old site: read(address, record) answers a reading of it (the old-site
  // module's crawlSite), or null when it cannot be read. keep: "articles" (the default) carries
  // its articles, "all" its other pages of words too, at their old addresses, "none" no page.
  // Without it, an old site named in the brief is passed over, as before.
  oldSite = null,
  // Looks up a name's TXT records, in the shape of node's dns.promises.resolveTxt: the proof a
  // client gives that an old site's address is theirs (hosts.js, checkProof). By default node's
  // own resolver; the tests give a stand-in, and no test asks the network.
  resolveTxt = null,
  log = () => {},
}) {
  const records = path.join(dataDir, 'clients');
  fs.mkdirSync(records, { recursive: true });
  const file = (site) => path.join(records, `${site.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  const read = (site) => (fs.existsSync(file(site)) ? JSON.parse(fs.readFileSync(file(site), 'utf8')) : null);
  // Written whole to a new file, then moved over the old: a record is never half-written.
  const save = (rec) => {
    rec.updated_at = new Date().toISOString();
    const f = file(rec.site);
    fs.writeFileSync(`${f}.new`, `${JSON.stringify(rec, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(`${f}.new`, f);
    return rec;
  };
  // A record that cannot be read is told, and passed over: it stops no other client.
  const all = () => fs.readdirSync(records).filter((f) => f.endsWith('.json')).flatMap((f) => {
    try { return [JSON.parse(fs.readFileSync(path.join(records, f), 'utf8'))]; } catch (error) { log({ journey: 'record unreadable', file: f, what: String(error?.message || error).slice(0, 500) }); return []; }
  });
  const step = (rec, state, extra = {}) => { Object.assign(rec, extra, { state }); rec.history.push({ state, at: new Date().toISOString() }); return save(rec); };
  const today = () => (brief.today ? brief.today() : new Date().toISOString().slice(0, 10));

  // A mail is written into the record in the same save as the step that makes it, and taken
  // out once it went: a code or a link that exists nowhere else (the stores keep only
  // digests) is not lost to a mail service that failed, or to a tick that stopped between the
  // step and the mail. It is sent again at the next tick; at worst, twice.
  const queue = (rec, m) => { rec.outbox = [...(rec.outbox || []), m]; return rec; };
  async function flush(rec) {
    while (rec.outbox?.length) {
      await mail(rec.outbox[0]);
      rec.outbox = rec.outbox.slice(1);
      save(rec);
    }
    return rec;
  }

  // ---- seam 1: a paid account opens its brief ---------------------------------------------
  // The intake is made first and written down; only then is the site marked as started, so a
  // tick that stops between the two makes no second intake.
  async function openBrief(s) {
    let rec = read(s.site_id);
    if (!rec) {
      const made = createIntake(brief.store, { label: s.company || 'New client', deciderRole: ACCOUNT_HOLDER, today: today(), testData: Boolean(brief.testData) });
      rec = { site: s.site_id, account: s.account_id, email: s.email, company: s.company, tier: s.tier, intake: made.intake, decider: made.person, state: 'brief', history: [{ state: 'brief', at: new Date().toISOString() }], rounds: [] };
      save(queue(rec, { to: s.email, subject: 'Your brief: the first step of your site', text: [
        `Thank you for signing up${s.company ? `, ${s.company}` : ''}. The first step is your brief, which you give by talking to your own assistant (Claude, ChatGPT, Gemini or another that connects to tools).`,
        `Add this address to your assistant as a connector: ${brief.address}`,
        `When it asks you to sign in, type this code: ${made.code}`,
        'It works once; you are then given a code of your own for your other assistants. You decide on the design, and you can invite colleagues from the chat.',
      ].join('\n\n') }));
      log({ journey: 'brief opened', site: s.site_id });
    }
    await flush(rec);
    await siteStarted(signup.env, s.site_id);
    return rec;
  }

  // ---- seam 2: a ready brief and the studio's words become a site folder, and round 1 -----
  function siteDir(rec) { return path.join(dataDir, 'sites', rec.site.replace(/[^A-Za-z0-9_-]/g, '_')); }

  async function briefReady(rec) {
    const out = exportBriefs(brief.store, rec.intake, today());
    if (!out.merged || out.merged.status !== 'ready') return rec;
    return step(rec, 'words', { brief_id: out.merged.brief_id });
  }

  async function wordsIn(rec) {
    const out = exportBriefs(brief.store, rec.intake, today());
    // The brief can stop being ready (a colleague joins, a new disagreement): it waits again.
    if (!out.merged || out.merged.status !== 'ready') return step(rec, 'brief');
    const w = await words(rec, out.merged);
    if (!w) return rec;
    const dir = siteDir(rec);
    fs.rmSync(dir, { recursive: true, force: true });
    // The client's own logo, if anyone on the brief sent one; else the site wears its name.
    writeSite(dir, out.merged, w, { logo: out.logo });
    const old = await carryOldSite(rec, dir, out.merged, w.origin);
    step(rec, 'review', { site_dir: dir, ...(w.origin ? { origin: w.origin } : {}), ...(old ? { old_site: old } : {}) });
    return openRound(rec);
  }

  // ---- the client's old site, when the brief names one --------------------------------------
  // Read once: the reading is kept in this module's folder, and a later tick (or a brief that
  // came back to "ready" after a change) folds the same reading again into the new site folder.
  // A site that cannot be read is passed over, and the record says so: the client's new site
  // does not wait on their old one.
  const oldDir = (rec) => path.join(dataDir, 'old-sites', rec.site.replace(/[^A-Za-z0-9_-]/g, '_'));
  async function readingOf(rec, address) {
    const f = path.join(oldDir(rec), 'reading.json');
    if (fs.existsSync(f)) {
      const kept = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (kept.address === address) return kept.crawl;
    }
    const crawl = await oldSite.read(address, rec);
    if (!crawl) return null;
    fs.mkdirSync(oldDir(rec), { recursive: true });
    fs.writeFileSync(`${f}.new`, `${JSON.stringify({ address, at: new Date().toISOString(), crawl })}\n`, { mode: 0o600 });
    fs.renameSync(`${f}.new`, f);
    return crawl;
  }
  async function carryOldSite(rec, dir, merged, origin) {
    const address = merged.company?.current_site;
    if (!address || !oldSite?.read) return null;
    const crawl = await readingOf(rec, address);
    if (!crawl) {
      log({ journey: 'old site not read', site: rec.site, address });
      return { address, read: false };
    }
    const facts = draftFacts(crawl);
    const folded = foldIntoSite(dir, { crawl, facts, keep: oldSite.keep || 'articles', today: today() });
    const mapped = await mapIntoSite(dir, crawl);
    // A rule that leads somewhere wrong is not built into a round: a person looks first.
    if (mapped.checks.wrong.length) throw new Error(`The old site's redirects do not all lead where they should: ${mapped.checks.wrong.slice(0, 5).map((w) => JSON.stringify(w)).join('; ')}`);
    fs.writeFileSync(path.join(oldDir(rec), 'facts.json'), `${JSON.stringify(facts, null, 2)}\n`);
    // The old site's hosts that are not the new site's own: each a question for the
    // decision-maker, unless it was answered before (a brief that came back to "ready").
    const old = { read: true, hosts: crawl.site.hosts, moved_hosts: crawl.site.movedHosts || [] };
    const asked = hostsToConfirm({ ...rec, origin }, old).filter((q) => !(rec.host_answers || []).some((a) => norm(a.host) === q.host));
    if (asked.length) {
      const settingsFile = path.join(dir, 'site.json');
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      const ids = new Set((settings.unconfirmed || []).map((e) => e.id));
      settings.unconfirmed = [...(settings.unconfirmed || []), ...asked.filter((q) => !ids.has(q.id)).map((q) => hostFact(q, crawl.site.start))];
      fs.writeFileSync(`${settingsFile}.new`, `${JSON.stringify(settings, null, 2)}\n`);
      fs.renameSync(`${settingsFile}.new`, settingsFile);
    }
    log({ journey: 'old site carried', site: rec.site, facts: folded.added.length, rules: mapped.rules.length, hosts_to_confirm: asked.map((q) => q.host) });
    return {
      address, read: true, origin: crawl.site.origin, hosts: old.hosts, moved_hosts: old.moved_hosts,
      facts_waiting: folded.added.filter((a) => !a.stated_by).length, facts_stated_by_client: folded.added.filter((a) => a.stated_by).length, kept_as_said: folded.kept.length,
      articles: folded.carried.articles.length, pages: folded.carried.pages.length,
      rules: mapped.rules,
    };
  }
  // Before the approved site goes live, its redirects are mapped again onto the site as
  // approved (a round can drop a page) and checked once more. The rules are the same unless
  // the site changed; a wrong one stops going live, with the reason, for a person.
  async function remapOldSite(rec) {
    if (!rec.old_site?.read) return;
    const crawl = await readingOf(rec, rec.old_site.address);
    if (!crawl) throw new Error('The old site\'s reading is gone from this module\'s folder, so its redirects cannot be checked before going live.');
    const mapped = await mapIntoSite(rec.site_dir, crawl, { previous: rec.old_site.rules });
    if (mapped.checks.wrong.length) throw new Error(`On the approved site, the old site's redirects do not all lead where they should: ${mapped.checks.wrong.slice(0, 5).map((w) => JSON.stringify(w)).join('; ')}`);
    rec.old_site.rules = mapped.rules;
    save(rec);
  }
  // The host names the live site answers on: the new site's own (its origin, from the studio's
  // words) and its twin with or without "www.", and the old site's hosts that a person said are
  // the client's own and whose proof record the client has added at their DNS, each with its
  // twin; never a host that another client's record gives to that client (hosts.js). Asked once
  // the site is live; asking again changes nothing.
  // The one host that is the site's own, which every other host sends on to: the host of the
  // new site's origin, as its pages name it; with no origin, the host the old site itself
  // answered on (where its start address led), so that search engines keep the address they
  // knew. Only ever one of the hosts to route (want): an old site's host that nobody confirmed or
  // proved, or that our records give to another site, is never canonical, so no other host is sent to
  // it. Null when neither is among them: then every host serves the site as it is.
  function canonicalHost(rec, want) {
    const of = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };
    const own = rec.origin ? of(rec.origin) : null;
    if (usable(own) && want.includes(own)) return own;
    const old = rec.old_site?.read && rec.old_site.origin ? of(rec.old_site.origin) : null;
    return usable(old) && want.includes(old) ? old : null;
  }
  // The live mail's line on the host names, when they were routed.
  function hostsLine(rec) {
    const attached = rec.hosts?.attached || [];
    if (!attached.length) return [];
    const oldWords = rec.old_site?.read ? ' The addresses of your old site lead to their new pages there, with permanent redirects.' : '';
    const own = rec.hosts.canonical;
    const others = attached.filter((h) => h !== own);
    if (!own || !attached.includes(own)) return [`It answers on ${attached.join(' and ')} too.${oldWords}`];
    return [`Its own address is ${own}.${others.length ? ` ${others.join(' and ')} ${others.length === 1 ? 'sends' : 'send'} every visitor on to the same page there.` : ''}${oldWords}`];
  }
  async function hostsDue(rec) {
    const plan = hostsPlan(rec, all());
    const { held, waiting } = plan;
    const publisher = siteControl.server.publisher;
    if (held.length && JSON.stringify(rec.hosts?.held ?? []) !== JSON.stringify(held)) {
      log({ journey: 'host names held: our records give them to another site', site: rec.site, held });
    }
    if (!plan.want.length || !rec.site_control || typeof publisher?.attachHosts !== 'function') return rec;
    // A confirmed host is routed only once its proof is found; one routed already stays as it is.
    const routed = new Set(rec.hosts?.attached || []);
    const { proven, unproven } = await proofsOf(rec, plan.toProve.filter((h) => !(routed.has(h) && routed.has(`www.${h}`))));
    const want = plan.want.filter((h) => routed.has(h) || !plan.toProve.includes(bare(h)) || proven.has(bare(h)));
    const also = { ...(held.length ? { held } : {}), ...(waiting.length ? { waiting } : {}), ...(unproven.length ? { unproven } : {}) };
    const canonical = canonicalHost(rec, want);
    const same = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
    if (rec.hosts?.attached && want.every((h) => rec.hosts.attached.includes(h)) && (rec.hosts.canonical ?? null) === canonical) {
      // Routed already; what is held, waits or waits for its proof is written down when it changes.
      if (!same(rec.hosts.held, also.held) || !same(rec.hosts.waiting, also.waiting) || !same(rec.hosts.unproven, also.unproven)) {
        const { held: h0, waiting: w0, unproven: u0, ...kept } = rec.hosts;
        rec.hosts = { ...kept, ...also };
        save(rec);
      }
      return rec;
    }
    try {
      const out = await publisher.attachHosts(rec.site_control.site, want, { canonical });
      // A host routed before stays in the list: nothing here takes one off at Cloudflare.
      rec.hosts = { attached: [...new Set([...routed, ...out.hosts])], canonical: out.canonical ?? null, redirects: out.redirects ?? [], ...also, at: new Date().toISOString() };
      log({ journey: 'host names routed', site: rec.site, hosts: out.hosts, canonical: rec.hosts.canonical });
    } catch (error) {
      // The site is live at its own address all the same; the host names wait for a person.
      rec.hosts = { ...(routed.size ? { attached: [...routed] } : {}), wanted: want, canonical, ...also, problem: String(error?.message || error).slice(0, 1000), at: new Date().toISOString() };
      log({ journey: 'host names not routed', site: rec.site, what: rec.hosts.problem });
    }
    save(rec);
    return rec;
  }

  // The site's token for its proof records: made once, kept on the record. The record on disk
  // is read first, so that a copy held by a tick under way never makes a second token.
  function proofToken(rec) {
    if (!rec.host_proof_token) rec.host_proof_token = read(rec.site)?.host_proof_token;
    if (!rec.host_proof_token) { rec.host_proof_token = crypto.randomBytes(16).toString('hex'); save(rec); }
    return rec.host_proof_token;
  }
  let resolver = resolveTxt;
  async function lookTxt(name) {
    if (!resolver) {
      const { Resolver } = await import('node:dns/promises');
      const r = new Resolver({ timeout: 4000, tries: 2 });
      resolver = (n) => r.resolveTxt(n);
    }
    return resolver(name);
  }
  // Looks for each host's proof record: { proven: Set of bare hosts, unproven: [{ host, record,
  // problem? }] }. A proof found is written in the record (host_proofs); the client is asked for
  // each record still missing, once (askForProof).
  async function proofsOf(rec, hosts) {
    const proven = new Set();
    const unproven = [];
    if (!hosts.length) return { proven, unproven };
    const token = proofToken(rec);
    // A proof seen once for this site's token stands: a client may add the record at their old
    // DNS provider before their domain moves to our account, where the record may not follow.
    const seenBefore = new Set((rec.host_proofs || []).filter((p) => p.token === token).map((p) => p.host));
    for (const host of hosts) {
      const seen = seenBefore.has(host) ? { proven: true } : await checkProof(host, token, lookTxt);
      if (seen.proven) {
        proven.add(host);
        if (!(rec.host_proofs || []).some((p) => p.host === host && p.token === token)) {
          rec.host_proofs = [...(rec.host_proofs || []), { host, token, at: new Date().toISOString() }];
          log({ journey: 'host name proved', site: rec.site, host });
        }
      } else {
        const { type, name, value } = proofRecord(host, token);
        unproven.push({ host, record: { type, name, value }, ...(seen.problem ? { problem: seen.problem } : {}) });
      }
    }
    askForProof(rec, unproven.map((u) => u.host));
    return { proven, unproven };
  }
  // The client is asked, once for each host, to add its proof record: one mail, one step. Only
  // for a host that waits on its proof: not one our records give to another client (held), and
  // not the site's own.
  function askForProof(rec, hosts) {
    const asked = new Set((rec.proof_asked || []).map((a) => a.host));
    const fresh = [...new Set(hosts.map(bare))].filter((h) => !asked.has(h));
    if (!fresh.length || !rec.email) return rec;
    const token = proofToken(rec);
    const at = new Date().toISOString();
    rec.proof_asked = [...(rec.proof_asked || []), ...fresh.map((host) => ({ host, at }))];
    queue(rec, { to: rec.email, subject: `One step to bring ${fresh.join(' and ')} to your new site`, text: proofAsk(fresh, token) });
    log({ journey: 'proof of host names asked', site: rec.site, hosts: fresh });
    return save(rec);
  }
  // The confirmed hosts that would be routed but for their proof, as things stand: asked for at
  // once when a person confirms them, so that the record can be in place by go-live.
  function askForConfirmed(rec) {
    const plan = hostsPlan(rec, all());
    const routed = new Set(rec.hosts?.attached || []);
    const proved = new Set((rec.host_proofs || []).filter((p) => p.token === rec.host_proof_token).map((p) => p.host));
    return askForProof(rec, plan.toProve.filter((h) => !routed.has(h) && !proved.has(h)));
  }

  // The decision-maker's answers to the old site's hosts, from a round's outcome, into the
  // record: the newest answer for a host is the one that counts. Kept on the record, not in the
  // site folder, so that a site folder written again (a brief that came back to "ready") does
  // not ask again what was answered.
  function hostAnswersIn(rec, outcome) {
    const answers = (outcome.facts || []).filter((f) => f.from === 'settings' && String(f.id).startsWith(`settings:${HOST_FACT_PREFIX}`));
    let changed = false;
    for (const f of answers) {
      const id = f.id.slice('settings:'.length);
      const q = hostsToConfirm(rec).find((x) => x.id === id);
      if (!q || (f.answer !== 'confirm' && f.answer !== 'drop')) continue;
      const entry = { host: q.host, answer: f.answer, by: f.by, at: f.at, how: `review round ${outcome.round}` };
      if ((rec.host_answers || []).some((a) => a.host === entry.host && a.at === entry.at && a.answer === entry.answer)) continue;
      rec.host_answers = [...(rec.host_answers || []), entry];
      changed = true;
    }
    if (changed) askForConfirmed(save(rec));
    return answers.map((f) => f.id.slice('settings:'.length));
  }

  // The team's go-live record: a person of the team says that these hosts (with their twins)
  // are the client's own. They are routed at the next tick, unless our records give one to
  // another site.
  function confirmHosts(site, hosts, { by }) {
    const rec = read(site);
    if (!rec) throw new Error(`No client record for site "${site}"`);
    if (!by || typeof by !== 'string') throw new Error('confirmHosts needs who confirms (by): a person of the team');
    const names = [...new Set((hosts || []).map((h) => bare(String(h).trim().toLowerCase())))];
    if (!names.length) throw new Error('confirmHosts needs at least one host name');
    for (const h of names) if (!usable(h) || !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) throw new Error(`"${h}" is not a host name: write it as www.example.com, with no scheme and no path`);
    const at = new Date().toISOString();
    rec.host_answers = [...(rec.host_answers || []), ...names.map((host) => ({ host, answer: 'confirm', by, at, how: 'the team\'s go-live record' }))];
    save(rec);
    log({ journey: 'host names confirmed by the team', site, hosts: names, by });
    // A confirmation is a claim; the client proves each host by a record at its DNS. The ask goes
    // to the client by mail, and is in the answer for the team to say in their own words.
    // Only for a host that would be routed but for its proof: not one held for another client.
    const toProve = new Set(hostsPlan(rec, all()).toProve);
    askForConfirmed(rec);
    const proofs = names.filter((h) => toProve.has(h)).map((h) => ({ host: h, record: (({ type, name, value }) => ({ type, name, value }))(proofRecord(h, proofToken(rec))) }));
    return { ...rec, proofs };
  }

  // ---- seam 3: a round is built and opened; its outcome goes into the brief ---------------
  async function openRound(rec) {
    const n = rec.rounds.length + 1;
    const out = path.join(siteDir(rec), '..', `${path.basename(siteDir(rec))}-round-${n}`);
    fs.rmSync(out, { recursive: true, force: true });
    const { definition } = await buildReview({ siteDir: rec.site_dir, outDir: out, quiet: true });
    // The round's key is written down before the store is asked, and sent with each ask for
    // this round: a tick that stopped after the store opened it, and before the answer was
    // kept, asks again with the same key and gets that round (with new links, since the first
    // answer's are lost), not a second one.
    if (rec.opening?.n !== n) { rec.opening = { n, key: crypto.randomBytes(24).toString('base64url') }; save(rec); }
    const r = await review.fetch(new Request(`${review.address}/v1/rounds`, { method: 'POST', headers: { authorization: `Bearer ${review.adminToken}`, 'content-type': 'application/json', 'idempotency-key': rec.opening.key }, body: JSON.stringify(definition) }));
    const opened = await r.json();
    if (r.status !== 201 && !(r.status === 200 && opened?.again === true)) throw new Error(`The review store did not open round ${n}: ${r.status} ${JSON.stringify(opened)}`);
    // The manage token is the account holder's, kept for them by our tooling; it is never mailed.
    rec.rounds.push({ n, folder: out, manage: opened.manage, people: definition.people, versions: definition.versions.map((v) => v.id), ...(opened.again ? { asked_again: true } : {}) });
    delete rec.opening;
    // Every person's own link goes to the account holder, who hands each to its person:
    // the brief holds jobs, not addresses, so nobody else can be written to. The links are
    // saved with the round, in its mail: the store keeps only their digests.
    const lines = definition.people.map((p) => `${p.role}${p.decider ? ' (decides)' : ''}: ${review.address}/#t=${opened.links[p.id]}`);
    queue(rec, { to: rec.email, subject: `Your site: round ${n} of the design is ready to look at`, text: [
      n === 1 ? `Your brief is in. Here are ${definition.versions.length} versions of your site, each a different direction.` : 'Here is the next version of your site, beside the one before it.',
      ...(n === 1 && rec.old_site?.read && definition.facts?.length ? [`We read your old site (${rec.old_site.address}). What it says that you have not told us yourself is on the pages as a draft: under "Facts to confirm", each shows the page of your old site it came from. Confirm it, correct it, or drop it; nothing of it goes live until you have.`] : []),
      ...(n === 1 && rec.old_site && !rec.old_site.read ? [`We could not read your old site (${rec.old_site.address}), so nothing from it is on these pages.`] : []),
      'Each person has a link of their own. Keep yours, and pass each other one to its person:',
      ...lines,
    ].join('\n\n') });
    save(rec);
    log({ journey: 'round opened', site: rec.site, round: n });
    return flush(rec);
  }

  async function outcomeIn(rec) {
    const round = rec.rounds.at(-1);
    // No round open: the last one was never opened (a tick stopped), or it ended in a next round.
    if (!round || (round.applied && round.applied.kind !== 'approved')) return openRound(rec);
    if (round.applied?.kind === 'approved') return step(rec, 'going_live', { approved: round.applied });
    const r = await review.fetch(new Request(`${review.address}/v1/round/outcome`, { headers: { authorization: `Bearer ${round.manage}` } }));
    const outcome = await r.json();
    if (r.status === 404 && outcome?.error === 'not_decided') return rec;
    if (r.status !== 200) throw new Error(`The review store did not give round ${round.n}'s outcome: ${r.status} ${JSON.stringify(outcome)}`);
    const hostFacts = new Set(hostAnswersIn(rec, outcome));
    const briefFile = path.join(rec.site_dir, 'brief.json');
    const before = JSON.parse(fs.readFileSync(briefFile, 'utf8'));
    // Applied once: the record says so, and applyOutcome itself refuses a round already in.
    // A tick that stopped after writing the brief and before the record finds it in already.
    const a = before.approval || {};
    const alreadyIn = outcome.decision.kind === 'approved' ? a.state === 'approved' && a.approved_version === outcome.decision.version : (a.rounds || []).some((x) => x.n === outcome.round);
    if (!alreadyIn) {
      const { brief: next } = applyOutcome(before, outcome);
      // The answers about the site's own settings (a person, a fact of its own) go to site.json,
      // first: a tick that stops between the two writes finds the brief not in, and writes both again.
      const settingsFile = path.join(rec.site_dir, 'site.json');
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      const own = applySettingsFacts(settings, outcome);
      // A question about the old site's address, answered, leaves site.json: its answer is in the
      // record (hostAnswersIn), and its words are said on no page.
      if (hostFacts.size && own.settings.unconfirmed) {
        own.settings.unconfirmed = own.settings.unconfirmed.filter((e) => !hostFacts.has(e.id));
        if (!own.settings.unconfirmed.length) delete own.settings.unconfirmed;
        own.left = own.left.filter((l) => ![...hostFacts].some((id) => l.includes(`"${id}"`)));
      }
      if (JSON.stringify(own.settings) !== JSON.stringify(settings)) {
        fs.writeFileSync(`${settingsFile}.new`, `${JSON.stringify(own.settings, null, 2)}\n`);
        fs.renameSync(`${settingsFile}.new`, settingsFile);
      }
      if (own.left.length) log({ journey: 'facts left for the team', site: rec.site, round: outcome.round, left: own.left });
      fs.writeFileSync(`${briefFile}.new`, `${JSON.stringify(next, null, 2)}\n`);
      fs.renameSync(`${briefFile}.new`, briefFile);
    }
    // What the decision-maker chose for each must-have no site here can have: the team adds what
    // was chosen in its place (a link to their Instagram page, say), or nothing where it is left
    // out. Kept on the round and on the approval the next step carries, and logged for the team
    // as bin/next-round.js prints it: the brief keeps the must-have in the client's words, so
    // nothing else would say what to add.
    const choices = (outcome.decision.cannot_build || []).map((c) => ({ rule: c.rule, text: c.text, choice: c.choice, ...(c.instead ? { instead: c.instead } : {}), by: c.by, at: c.at }));
    const left = cannotBuildLeft(outcome);
    round.applied = { kind: outcome.decision.kind, version: outcome.decision.version, by: outcome.decision.by, at: outcome.decision.at, ...(choices.length ? { cannot_build: choices, left_for_team: left } : {}) };
    save(rec);
    if (left.length) log({ journey: 'choices left for the team', site: rec.site, round: outcome.round, left });
    if (outcome.decision.kind === 'approved') return step(rec, 'going_live', { approved: round.applied });
    return openRound(rec);
  }

  // ---- seam 4: the approved site goes live in site control, and the fee starts ------------
  async function goLiveNow(rec) {
    const ids = siteControlIds(rec.site, rec.account);
    const { server, check } = siteControl;
    // Seeded in three steps, each found done if a tick stopped after it: the account (made
    // once by its id), the site, and its first version from the approved site folder.
    let store;
    if (!rec.site_control) {
      await remapOldSite(rec);
      const account = await accountFor(rec, ids);
      try { store = await server.sites.open(ids.site); } catch (error) {
        if (error?.code !== 'no_site') throw error;
        store = await server.sites.create({ id: ids.site, account, name: rec.company || ids.site });
      }
      if (store.head() === 0) await store.importFolder(rec.site_dir, { by: STUDIO(account) });
      rec.site_control = { site: ids.site, account };
      save(rec);
    } else store = await server.sites.open(ids.site);
    // Already live (a tick that stopped after the switch): the fee is what is left to do.
    // db: the core roll-out's hold is asked, as for any first go-live (rollout.js).
    if (!store.live()) await goLive({ store, publisher: server.publisher, db: server.db, check });
    const address = await server.publisher.liveUrl(ids.site);
    await hostsDue(rec);
    // That the site is live is a fact; the fee follows. If Stripe cannot be reached now,
    // the sign-up module's own timer starts the fee later, since it was told the site is live,
    // and the conductor asks again at each tick until sign-up gives a settled answer.
    const fee = await feeFor(rec);
    queue(rec, { to: rec.email, subject: 'Your site is live', text: [
      `Your site is live at ${address}`,
      ...hostsLine(rec),
      `From now on you change it by talking to your assistant. Add this address as a connector: ${server.mcpUrl}`,
      `It signs you in with a code mailed to this address (${rec.email}). Then ask for what you want: "swap that photo", "write up this idea and post it today".`,
      // Only what is so: the fee line is there when sign-up says the fee runs.
      ...(FEE_RUNS.has(fee.result) ? ['Your monthly fee starts today, as your plan says.'] : []),
    ].join('\n\n') });
    step(rec, 'live', { live_address: address, live_version: store.live()?.version ?? null, fee });
    log({ journey: 'live', site: rec.site, fee: fee.result });
    return flush(rec);
  }

  // The site-control account the site goes under. Site control has one account for each
  // address, since its sign-in codes go to the address: where the address that paid is
  // already an account's there (a client with a second site, or one the studio set up), the
  // new site joins that account, and the client signs in once and picks the site. The address
  // is the one that paid, so whoever reads its codes is the client. An account that has ended
  // signs in no more (auth.js), and is not ours to bring back: that stops this client's step,
  // with the reason, for a person.
  async function accountFor(rec, ids) {
    const { server } = siteControl;
    const holder = rec.email ? await server.auth.accountWithEmail(rec.email) : null;
    if (holder && holder.id !== ids.account) {
      if (holder.ended) throw new Error(`The address that paid is that of site control's account ${holder.id}, which has ended, so the site cannot go under it, and no second account can have the address. A person in the studio decides: bring that account back, or give this client another address.`);
      log({ journey: 'joins the account that has the address', site: rec.site, account: holder.id });
      return holder.id;
    }
    await server.auth.createAccount({ id: ids.account, name: rec.company || rec.email, email: rec.email });
    return ids.account;
  }

  // ---- after going live: may the client still change their site? -------------------------
  // Sign-up's word on it is asked at each tick and written into site control as a pause on
  // the site's changes (mcp-server/src/holds.js), or no pause. Site control keeps it in its
  // own database and does not ask sign-up itself: the conductor already holds both and the
  // tie between their ids (one way only: site control's are hashes of sign-up's), and asks
  // sign-up at each tick anyway; and a client's tools then answer the same whether or not
  // sign-up can be reached at that moment. The price is up to one tick between Stripe's last
  // word and the pause, or its end: the tick runs every few minutes, and Stripe's retries
  // before payments finally fail take weeks. Sign-up not answering changes nothing: the pause,
  // or its absence, stays as it was.
  async function editingDue(rec) {
    if (!rec.site_control || !siteControl.server.holds) return rec;
    let s;
    try { s = await standingOf(signup.env, rec.account); } catch (error) {
      log({ journey: 'sign-up did not say whether the client may edit', site: rec.site, what: String(error?.message || error).slice(0, 300) });
      return rec;
    }
    if (!s) return rec;
    const holds = siteControl.server.holds;
    const paused = s.may_edit === false;
    if (paused) await holds.set(rec.site_control.site, pauseReason(s));
    else await holds.clear(rec.site_control.site);
    const state = paused ? 'paused' : 'open';
    if (rec.editing?.state !== state) {
      rec.editing = { state, since: new Date().toISOString(), ...(paused && s.site_down_at ? { site_up_until: day(s.site_down_at) } : {}) };
      save(rec);
      log({ journey: paused ? 'changes paused' : 'changes open', site: rec.site });
    }
    return rec;
  }

  // Sign-up's answer to "this site went live". Settled answers end the asking; the others
  // (Stripe did not answer, sign-up is not set up, sign-up could not read the site) are asked
  // again at the next tick. Asking twice starts the fee once: sign-up asks Stripe first, and
  // its call to Stripe carries an idempotency key.
  async function feeFor(rec) {
    try {
      const r = await wentLive(signup.env, rec.site);
      return { ...r, settled: SETTLED.has(r.result), at: new Date().toISOString() };
    } catch (error) {
      return { result: 'left_to_the_signup_timer', status: error?.status ?? null, settled: false, at: new Date().toISOString() };
    }
  }
  async function feeDue(rec) {
    if (!rec.fee || rec.fee.settled) return rec;
    rec.fee = await feeFor(rec);
    save(rec);
    if (rec.fee.settled) log({ journey: 'fee', site: rec.site, fee: rec.fee.result });
    return rec;
  }

  async function advance(rec) {
    await flush(rec);
    switch (rec.state) {
      case 'brief': return briefReady(rec);
      case 'words': return wordsIn(rec);
      case 'review': return outcomeIn(rec);
      case 'going_live': return goLiveNow(rec);
      case 'live': return editingDue(await feeDue(await hostsDue(rec)));
      default: return rec;
    }
  }

  // Everything that is due, once. A step whose state moved on is taken up at once, in the
  // same tick, until a client waits on a person (their brief, the studio's words, the review).
  // One tick at a time: a tick asked for while one runs is that same tick.
  let running = null;
  function tick() {
    running ??= runTick().finally(() => { running = null; });
    return running;
  }
  async function runTick() {
    // A brief that cannot be opened is told to a person, by sign-up's notes, and the client is
    // in this tick's answer: not only in the log. It is tried again at the next tick.
    const notOpened = [];
    for (const s of await sitesToStart(signup.env)) {
      try { await openBrief(s); } catch (error) {
        const what = String(error?.message || error).slice(0, 500);
        log({ journey: 'brief not opened', site: s.site_id, what });
        notOpened.push({ site: s.site_id, state: 'not_started', problem: `the brief could not be opened: ${what}` });
        try { await briefNotOpenedFor(signup.env, s.site_id, { account: s.account_id, what }); } catch (e) {
          log({ journey: 'the note that a brief was not opened could not be written', site: s.site_id, what: String(e?.message || e).slice(0, 500) });
        }
      }
    }
    for (let rec of all()) {
      // One client's fault stops that client's step, not the others': it is written in the
      // record for the studio, and the step is tried again at the next tick.
      try {
        for (let guard = 0; guard < STATES.length + 2; guard++) {
          const before = `${rec.state}:${rec.rounds.length}`;
          rec = await advance(rec);
          if (`${rec.state}:${rec.rounds.length}` === before) break;
        }
        if (rec.problem) { delete rec.problem; save(rec); }
      } catch (error) {
        rec = read(rec.site);
        rec.problem = { at: new Date().toISOString(), state: rec.state, what: String(error?.message || error).slice(0, 2000) };
        save(rec);
        log({ journey: 'stopped', site: rec.site, state: rec.state, what: rec.problem.what });
      }
    }
    // Where each client is; the records themselves (with each round's manage token) stay here.
    return [...notOpened, ...all().map(({ site, state, problem }) => ({ site, state, problem: problem?.what ?? null }))];
  }

  return { tick, record: read, records: all, siteControlIds, confirmHosts };
}
