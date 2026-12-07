// One command, from a site's address to a one-page report a prospect can read before signing
// up: their old site's scores beside those of the draft rebuild we would make from it, how many
// old addresses keep a page, and where an assistant would find the answers to a buyer's questions
// on each. Every figure in the report comes from a file this run writes beside it (run.json
// names each one), and every fact drawn from the old site is shown as unconfirmed.
//
// The steps, each timed:
//   1. read the old site (or take a reading made before, with --reading);
//   2. draft the facts part of a brief from it (facts.json, each fact marked to confirm);
//   3. write the sample site folder from those facts, and build it as a draft;
//   4. map every old address to a page of the draft, and check each one served here;
//   5. score the old site (live, unless a saved scorecard is given) and the draft (served here);
//   6. place the answers to the assistant test's buyer questions on each site, offline;
//   7. write report.md, the same figures as a designed page (report.html), and run.json.
//
// The draft builds closed to search engines, as every draft does until the client confirms its
// facts: the report says how many of its links points that lock costs, since a published site
// would not have it. Nothing here publishes, deploys or sends anything; the only requests that
// leave this machine are the reading of the address given and its scoring.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { crawlSite } from './crawl.js';
import { get } from './http.js';
import { draftFacts, factsMarkdown } from './facts.js';
import { writeSampleSite } from './sample.js';
import { readNewSite, mapAddresses, checkRedirects, mapMarkdown, joinRedirects } from './map.js';
import { whereAnswersSit, oldPages, builtPages, norm } from './answers.js';
import { renderPage, noRuleWords, rulesWords, readingNote, limitWords } from './page.js';

const SCORES = [['speed', 'Speed'], ['schema', 'Schema'], ['feeds', 'Feeds'], ['links', 'Links'], ['basics', 'Page basics']];
const writeJson = (f, v) => fs.writeFileSync(f, `${JSON.stringify(v, (k, x) => (x instanceof Map ? Object.fromEntries(x) : x), 2)}\n`);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const hostOf = (u) => new URL(u).hostname.replace(/^www\./, '');

// The error a run stops with when there is nothing to report on: it names what the reading met,
// and run.json beside it says the same (run.stopped).
export class ProspectStopped extends Error {
  constructor(message) { super(message); this.name = 'ProspectStopped'; this.code = 'PROSPECT_STOPPED'; }
}

// What a reading leaves out: a redirect of the start address it would not follow, its home page
// unread, and a stop before every address it knew of was asked for. The reports say each, with
// the pages that were read.
export function readingLimits(crawl) {
  const lim = { pagesRead: crawl.addresses.filter((a) => a.status === 200 && Array.isArray(a.blocks)).length };
  const r = crawl.site.refused;
  if (r) lim.refused = { from: r.from, to: r.to, status: r.status, code: r.code || null, why: r.code ? r.why : 'it leaves https, or the public web' };
  const home = homeAnswer(crawl);
  if (home) lim.homeUnread = home;
  if (crawl.timedOut || crawl.capped) lim.cut = { by: crawl.timedOut ? 'time' : 'pages', limitMs: crawl.maxMs ?? null, maxPages: crawl.maxPages ?? null, unread: crawl.unread ?? 0, ms: crawl.ms ?? null };
  return lim;
}

// What the home page answered, when it was not read as a page: null when it was.
function homeAnswer(crawl) {
  const key = (() => { try { const u = new URL(crawl.site.home); return u.pathname + u.search; } catch { return '/'; } })();
  const home = crawl.addresses.find((a) => a.path === key) || crawl.addresses.find((a) => a.path === '/');
  if (home?.status === 200 && Array.isArray(home.blocks)) return null;
  let what = 'was never asked for';
  if (home?.skipped === 'robots') what = 'is closed to crawlers by the site\'s robots file';
  else if (home?.error) what = `could not be reached (${home.error})`;
  else if (home?.redirect) what = home.redirect.to ? `answered ${home.status}, a redirect to ${home.redirect.to}` : `answered ${home.status}, a redirect to no address`;
  else if (home?.status != null && home.status !== 200) what = `answered ${home.status}`;
  else if (home?.status === 200) what = `answered with ${home.type || 'something'} that is not a web page`;
  return { url: crawl.site.home, what };
}

// Why no page of a reading could be read, in plain sentences: the redirect it would not follow,
// what the home page answered, and the limit that stopped it, each that applies.
export function nothingRead(crawl, address) {
  const lim = readingLimits(crawl);
  const S = [];
  const r = lim.refused;
  if (r) S.push(`No page of ${address} could be read. ${r.from} answered with a ${r.status} redirect to ${r.to}, and the reading does not follow it, as ${r.why}; nothing answered on ${new URL(r.from).origin} itself.`);
  else S.push(`No page of ${address} could be read: its home page, ${lim.homeUnread.url}, ${lim.homeUnread.what}, and no other address it asked for answered with a web page.`);
  if (lim.cut) S.push(`The reading stopped at ${limitWords(lim.cut)}, with ${lim.cut.unread} ${lim.cut.unread === 1 ? 'address' : 'addresses'} it knew of not yet asked for.`);
  return S.join(' ');
}
export async function prospectReport({ address, out, reading = null, oldScores = null, delayMs = 1000, maxPages = 3000, maxMs = undefined, crawlWith = {}, scoreMaxPages = 600, runs = 3, speedPages = 6, chromium, proxy = process.env.HTTPS_PROXY || process.env.https_proxy, log = () => {}, now = () => new Date() }) {
  const t0 = Date.now();
  const startedAt = now().toISOString();
  fs.mkdirSync(out, { recursive: true });
  const steps = [];
  const step = async (name, fn) => { const s = Date.now(); log(`${name}...`); try { return await fn(); } finally { steps.push({ step: name, ms: Date.now() - s }); } };
  const run = { tool: 'old-site prospect 0.1', address, startedAt, out: path.resolve(out), commit: commitOf(), options: { delayMs, maxPages, maxMs: maxMs ?? null, scoreMaxPages, runs, speedPages, reading: reading ? path.resolve(reading) : null, oldScores: oldScores ? path.resolve(oldScores) : null }, files: {} };

  // 1. The reading.
  let crawl;
  let readingDir;
  if (reading) {
    readingDir = path.resolve(reading);
    crawl = await step('take the reading made before', () => readJson(path.join(readingDir, 'crawl.json')));
    if (hostOf(crawl.site.home) !== hostOf(address)) throw new Error(`The reading in ${reading} is of ${crawl.site.home}, not of ${address}.`);
    run.reading = { reused: true, folder: readingDir, startedAt: crawl.startedAt, endedAt: crawl.endedAt, ms: crawl.ms, requests: crawl.requests };
  } else {
    readingDir = path.join(out, 'reading');
    fs.mkdirSync(path.join(readingDir, 'pages'), { recursive: true });
    const kept = {};
    const keep = (p, html) => {
      const name = `${crypto.createHash('sha1').update(p).digest('hex').slice(0, 20)}.html.gz`;
      fs.writeFileSync(path.join(readingDir, 'pages', name), zlib.gzipSync(html));
      kept[p] = name;
    };
    // crawlWith: for the tests alone (a stand-in for the network, a clock).
    crawl = await step('read the old site', () => crawlSite({ start: address, delayMs, maxPages, ...(maxMs ? { maxMs } : {}), keep, log, ...crawlWith }));
    writeJson(path.join(readingDir, 'crawl.json'), crawl);
    writeJson(path.join(readingDir, 'pages', 'index.json'), kept);
    run.reading = { reused: false, folder: readingDir, startedAt: crawl.startedAt, endedAt: crawl.endedAt, ms: crawl.ms, requests: crawl.requests };
  }
  run.files.reading = path.join(readingDir, 'crawl.json');
  // A run that cannot go on stops here, says why in run.json, and throws that same reason.
  const stop = (at, why) => {
    run.stopped = { at, why };
    run.endedAt = now().toISOString();
    run.ms = Date.now() - t0;
    run.steps = [...steps, { step: at, stopped: true }];
    // A report left by an earlier run into the same folder would now look like this run's.
    for (const f of ['report.md', 'report.html']) fs.rmSync(path.join(out, f), { force: true });
    writeJson(path.join(out, 'run.json'), run);
    throw new ProspectStopped(`${why} No report was written; ${path.join(out, 'run.json')} says the same.`);
  };
  run.reading.limits = readingLimits(crawl);
  if (!run.reading.limits.pagesRead) stop('read the old site', nothingRead(crawl, address));

  // The old site's file for AI assistants: kept by the reading, or asked for now, once.
  const llms = await step('the old site\'s file for assistants', () => oldLlms(crawl, readingDir, out, now));
  run.oldLlms = llms.record;

  // 2. The facts.
  const facts = await step('draft the facts', () => draftFacts(crawl));
  writeJson(path.join(out, 'facts.json'), facts);
  fs.writeFileSync(path.join(out, 'facts.md'), factsMarkdown(facts));
  run.files.facts = path.join(out, 'facts.json');

  // 3. The draft rebuild.
  // A build takes an https address only: an old site served on this machine (the tests' invented
  // one) gets an invented address on a reserved test domain.
  const draftOrigin = crawl.site.origin.startsWith('https://') ? crawl.site.origin : 'https://old-site.example';
  run.draftOrigin = draftOrigin;
  const siteDir = path.join(out, 'draft-site');
  const builtDir = path.join(out, 'draft-build');
  const sample = await step('write the draft site', () => {
    try {
      return writeSampleSite(siteDir, { facts, crawl, updated: startedAt.slice(0, 10), origin: draftOrigin });
    } catch (e) {
      if (!/drafted facts lack/.test(e.message)) throw e;
      const lim = run.reading.limits;
      const which = ['a name', 'a one-line description', 'an offer'].filter((_, i) => !(i === 0 ? facts.draft.company?.name : i === 1 ? facts.draft.company?.one_liner : facts.draft.offers?.length));
      const note = readingNote({ reading: run.reading }).replace(/ So the facts[\s\S]*$/, '');
      return stop('write the draft site', `From the ${n_(lim.pagesRead, 'page', 'pages')} read of ${address}, the drafted facts lack ${listOf(which)}, which the draft rebuild needs.${note ? ` ${note}` : ''}`);
    }
  });
  await step('build the draft', async () => {
    const { buildSite } = await import('../../core/build.js');
    fs.rmSync(builtDir, { recursive: true, force: true });
    await buildSite({ siteDir, outDir: builtDir, draft: true, quiet: true });
  });
  const record = readJson(path.join(builtDir, 'build.json'));

  // 4. The move.
  const map = await step('map and check every old address', async () => {
    const site = await readNewSite(builtDir);
    const m = mapAddresses(crawl, site, { formPath: site.formPath || '/api/lead' });
    m.checks = await checkRedirects(m, site);
    return m;
  });
  writeJson(path.join(out, 'map.json'), map);
  writeJson(path.join(out, 'redirects.json'), map.redirects);
  fs.writeFileSync(path.join(out, '_redirects'), map.redirectsFile);
  fs.writeFileSync(path.join(out, 'map.md'), mapMarkdown(map));
  joinRedirects(siteDir, map.redirects);
  // The rules go into the served draft the way the check served them: after the build's own.
  const rf = path.join(builtDir, 'public', '_redirects');
  const before = fs.existsSync(rf) ? fs.readFileSync(rf, 'utf8') : '';
  fs.writeFileSync(rf, `${before}${before && !before.endsWith('\n') ? '\n' : ''}${map.redirectsFile}`);
  run.files.map = path.join(out, 'map.json');

  // 5. The scores.
  const { scoreSite } = await import('../../check/scorecard.js');
  const { renderMarkdown } = await import('../../bin/scorecard.js');
  let old;
  if (oldScores) {
    old = await step('take the old site\'s saved scores', () => pickScores(readJson(oldScores), crawl));
    old.source = { saved: path.resolve(oldScores) };
  } else {
    old = await step('score the old site', async () => {
      try {
        return await scoreSite({ chromium, home: crawl.site.home, label: hostOf(address), proxy, maxPages: scoreMaxPages, speedPages, runs, log });
      } catch (e) {
        return { label: hostOf(address), error: String(e.message).split('\n')[0] };
      }
    });
    old.source = { live: crawl.site.home };
    old.kind = 'the live site';
  }
  const draft = await step('score the draft', async () => {
    const { startServer } = await import('../../check/server.js');
    const server = await startServer({ dir: builtDir, withLeadStore: false });
    try {
      const r = await scoreSite({ chromium, home: `${server.url}/`, label: 'draft rebuild', proxy, maxPages: scoreMaxPages, speedPages, runs, log });
      return { ...r, kind: 'the draft, built and served on this machine' };
    } finally { await server.close(); }
  });
  writeJson(path.join(out, 'scorecard-old.json'), [old]);
  writeJson(path.join(out, 'scorecard-draft.json'), [draft]);
  fs.writeFileSync(path.join(out, 'scorecard.md'), renderMarkdown([old, draft].filter((r) => r.scores || r.error)));
  run.files.scoresOld = oldScores ? path.resolve(oldScores) : path.join(out, 'scorecard-old.json');
  run.files.scoresDraft = path.join(out, 'scorecard-draft.json');

  // Pages the draft builds that no link of it reaches: the scorecard's crawl follows links only.
  const built = record.pages.filter((p) => !['thanks', 'notfound'].includes(p.kind)).map((p) => p.path);
  const reached = new Set((draft.schema?.pages || []).map((p) => new URL(p.url).pathname));
  const unlinked = built.filter((p) => !reached.has(p));

  // 6. Where the answers sit.
  const draftRead = builtPages(path.join(builtDir, 'public'), draftOrigin);
  const answers = await step('place the buyer questions\' answers', () => whereAnswersSit({ facts, crawl, old: oldPages(crawl, llms.text), draft: draftRead }));
  // The evidence drawn from the old site: on which of the draft's pages does it appear? (A draft may
  // show it, marked; a public build shows none of it until the client confirms each line.)
  const proofTexts = facts.facts.filter((f) => f.pointer === '/proof/-').map((f) => f.value?.text || '');
  const draftText = ` ${draftRead.pages.map((p) => norm(p.text)).join(' ')} `;
  const proofShown = proofTexts.filter((x) => { const t = norm(x).split(' ').slice(0, 8).join(' '); return t && draftText.includes(` ${t} `); }).length;
  writeJson(path.join(out, 'answers.json'), answers);
  run.files.answers = path.join(out, 'answers.json');

  // 7. The report.
  run.endedAt = now().toISOString();
  run.ms = Date.now() - t0;
  run.steps = steps;
  run.facts = { drafted: facts.facts.length, people: facts.people?.length || 0, missing: facts.missing, notDrawn: facts.not_drawn };
  run.draft = { pages: built.length, unlinked: unlinked.length, unlinkedPages: unlinked, offers: sample.offers, articles: sample.carried.carried.length, otherPages: sample.pages.length, proofDrafted: proofTexts.length, proofShown, draft: record.draft === true };
  run.map = { ...map.counts, checked: map.checks.asked, asPlanned: map.checks.ok };
  run.scores = { old: summary(old), draft: summary(draft) };
  run.answers = answers.totals;
  run.files.page = path.join(out, 'report.html');
  writeJson(path.join(out, 'run.json'), run);
  const md = renderReport({ run, answers, old, draft, facts });
  fs.writeFileSync(path.join(out, 'report.md'), md);
  fs.writeFileSync(path.join(out, 'report.html'), renderPage({ run, answers, facts }));
  run.ms = Date.now() - t0; // the report written, too
  run.reportWrittenAt = now().toISOString();
  writeJson(path.join(out, 'run.json'), run);
  return { run, report: md };
}

// The designed page again, from a run's saved files alone: nothing is read, scored or built.
// For a run made before the page existed, or after the page's design changes.
export function pageFromRun(folder) {
  const run = readJson(path.join(folder, 'run.json'));
  const html = renderPage({ run, answers: readJson(path.join(folder, 'answers.json')), facts: readJson(path.join(folder, 'facts.json')) });
  const file = path.join(folder, 'report.html');
  fs.writeFileSync(file, html);
  return { file, html };
}

function commitOf() {
  try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path.dirname(new URL(import.meta.url).pathname), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; }
}

// The old site's /llms.txt: from the reading if it kept it, else asked for once now, if the
// reading saw one answer.
async function oldLlms(crawl, readingDir, out, now) {
  const seen = crawl.addresses.find((a) => a.path === '/llms.txt');
  if (!seen || seen.status !== 200) return { text: null, record: { state: 'none', note: seen ? `the reading found /llms.txt answering ${seen.status}` : 'the reading found no /llms.txt' } };
  const index = path.join(readingDir, 'pages', 'index.json');
  const kept = fs.existsSync(index) ? readJson(index)['/llms.txt'] : null;
  if (kept) return { text: zlib.gunzipSync(fs.readFileSync(path.join(readingDir, 'pages', kept))).toString('utf8'), record: { state: 'kept by the reading', at: crawl.endedAt } };
  const r = await get(new URL('/llms.txt', crawl.site.origin).href);
  if (r.status === 200 && r.body != null) {
    const file = path.join(out, 'old-llms.txt');
    fs.writeFileSync(file, r.body);
    return { text: r.body, record: { state: 'asked for now: the reading did not keep it', at: now().toISOString(), file, bytes: Buffer.byteLength(r.body) } };
  }
  return { text: null, record: { state: 'not read', note: `the reading saw it, but asking for it now gave ${r.status ?? r.error}` } };
}

// A saved scorecard run (a list of results): the one for this site's host.
function pickScores(list, crawl) {
  const host = hostOf(crawl.site.home);
  const r = [].concat(list).find((x) => x.home && hostOf(x.home) === host);
  if (!r) throw new Error(`The saved scorecard holds no result for ${host}.`);
  return { ...r, kind: `the live site, scored ${r.readAt}` };
}

function summary(r) {
  if (!r || r.error) return { error: r?.error || 'not scored' };
  const pages = r.speed?.pages || [];
  const lcp = pages.map((p) => p.metrics.lcp).filter(Number.isFinite).sort((a, b) => a - b);
  const kb = pages.map((p) => p.metrics.bytes / 1024).filter(Number.isFinite).sort((a, b) => a - b);
  const mid = lcp.length ? (lcp.length % 2 ? lcp[(lcp.length - 1) / 2] : (lcp[lcp.length / 2 - 1] + lcp[lcp.length / 2]) / 2) : null;
  return {
    ...r.scores, readAt: r.readAt, home: r.home, pages: r.pages, draftLock: Boolean(r.draft), lockPoints: r.draft ? r.links?.draftGatePoints ?? null : 0,
    lcpMs: mid == null ? null : Math.round(mid), weightKb: kb.length ? [Math.round(kb[0]), Math.round(kb[kb.length - 1])] : null,
    articleAuthorsPart: (r.schema?.parts || []).find((p) => /authors are people/i.test(p.name)) || null,
    orphanPart: (r.links?.parts || []).find((p) => /orphan/i.test(p.name)) || null,
    linksOther: (r.links?.parts || []).filter((p) => !p.draftGate && !p.na && p.points < p.max).map((p) => ({ name: p.name, lost: Math.round((p.max - p.points) * 10) / 10, found: String(p.value) })),
  };
}

// ---- the report --------------------------------------------------------------------------------

const PLACE = { front: 'home page or assistant file', deeper: 'deeper page only', none: 'not found', unknown: 'nothing to look for' };
const mins = (ms) => (ms >= 90000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 1000)} s`);
const day = (iso) => String(iso || '').slice(0, 10);
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const kbRange = (r) => (!r ? '-' : r[0] === r[1] ? `${r[0]} KB` : `${r[0]} to ${r[1]} KB`);
const n_ = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const cut = (s, n = 70) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export function renderReport({ run, answers, old, draft, facts }) {
  const host = hostOf(run.address);
  const o = run.scores.old;
  const d = run.scores.draft;
  const m = run.map;
  const own = m.same + m.page;
  // Of the addresses that get no rule, those the reading asked for: dead, or with no rule possible.
  const ruled = m.gone - (m.unasked || 0);
  const pct = (n) => `${Math.round((n / Math.max(1, m.addresses)) * 100)}%`;
  const L = [];
  const name = facts?.draft?.company?.name;
  L.push(`# ${name ? `${name} (${host})` : host}: your site today beside the rebuild we would draft from it`);
  L.push('');
  L.push(`Prepared ${day(run.endedAt)} from a reading of ${run.address} made ${day(run.reading.endedAt)}. The rebuild is a draft made only for this comparison: it is not published, and every fact in it was drawn from your site and is waiting for you to confirm it.`);
  L.push('');
  const partial = readingNote(run);
  if (partial) { L.push(`**Read this first.** ${partial}`); L.push(''); }

  // In short.
  const better = [];
  const worse = [];
  if (!o.error && !d.error) {
    for (const [k, name] of SCORES) {
      if (d[k] > o[k]) better.push(`${name.toLowerCase()} ${o[k]} to ${d[k]}`);
      if (d[k] < o[k]) worse.push(`${name.toLowerCase()} ${o[k]} to ${d[k]}`);
    }
  }
  const a = run.answers;
  const short = [];
  if (better.length) short.push(`The rebuild scores higher on ${listOf(better)}.`);
  if (!o.error && !d.error && !better.length && !worse.length) short.push('The rebuild scores the same as your site on all five measures.');
  if (worse.length) {
    const lockOnly = worse.length === 1 && d.links < o.links && d.draftLock && d.lockPoints != null && d.lockPoints >= 100 - d.links;
    short.push(lockOnly ? `It scores lower only on links, and only because a draft is locked against search engines: all ${d.lockPoints} points it loses there are the lock's, which a published site does not have${run.draft.unlinked ? ` (once open, its ${run.draft.unlinked} pages that no link reaches yet would cost some of them: see below)` : ''}.` : `It scores lower on ${listOf(worse)}${d.draftLock ? `, partly because a draft is locked against search engines (${d.lockPoints} links points)` : ''}.`);
  }
  if (o.error) short.push(`Your site could not be scored this time (${o.error}).`);
  short.push(`${own} of your ${m.addresses} old addresses (${pct(own)}) keep a page of their own, with a redirect where the address changes.`);
  const lost = answers.rows.filter((r) => r.old.place === 'front' && r.draft.place !== 'front').map((r) => r.question.replace(/\?$/, '').toLowerCase());
  short.push(`Of ${answers.asked} questions a buyer might ask an AI assistant, the answer sits on the home page or in the file written for assistants for ${a.draft.front} on the rebuild, against ${a.old.front} on your site today${run.reading.limits?.homeUnread ? ' (whose home page could not be read, so that count leaves it out)' : ''}${lost.length ? `; but ${lost.length === 1 ? 'one moves' : `${lost.length} move`} off the front page on the rebuild (${lost.join('; ')})` : ''}.`);
  L.push(`**In short.** ${short.join(' ')}`);
  L.push('');

  // Scores.
  L.push('## Scores, out of 100');
  L.push('');
  L.push('| | Your site today | Draft rebuild | |');
  L.push('|---|---|---|---|');
  for (const [k, name] of SCORES) {
    let note = '';
    if (k === 'links' && d.draftLock) note = d.lockPoints >= 100 - d.links ? `All ${100 - d.links} points lost are the draft's lock against search engines; a published site has none${run.draft.unlinked ? ', but would lose some to pages no link reaches' : ''}` : `${d.lockPoints} of the ${100 - d.links} points lost are the draft's lock against search engines; the rest: ${d.linksOther.map((x) => `${x.name.toLowerCase()} (${x.found})`).join('; ')}`;
    if (k === 'schema' && d.articleAuthorsPart && d.articleAuthorsPart.points < d.articleAuthorsPart.max) note = `${d.articleAuthorsPart.max - d.articleAuthorsPart.points} points lost because articles are carried under the company, not the person who wrote them`;
    if (k === 'speed' && /^https:/.test(o.home || '')) note = 'Your site measured over the internet, the draft on the machine that tested it, so the draft\'s figures leave out network distance';
    L.push(`| ${name} | ${o.error ? 'not scored' : o[k]} | ${d.error ? 'not scored' : d[k]} | ${note} |`);
  }
  if (!o.error && !d.error) {
    L.push(`| Largest paint, middle page | ${o.lcpMs} ms | ${d.lcpMs} ms | Under a phone's throttled network; lower is faster |`);
    L.push(`| Page weight | ${kbRange(o.weightKb)} | ${kbRange(d.weightKb)} | The pages whose speed was measured |`);
  }
  L.push('');
  L.push(`Speed is how fast pages show on a phone. Schema is the data that tells search engines and assistants who you are and what each page is. Feeds let readers and other sites pick up your articles. Links: whether pages link up, can be found and are open to search engines. Page basics: titles, descriptions, headings, picture text and share cards.`);
  L.push('');

  // Addresses.
  L.push('## Your old addresses');
  L.push('');
  L.push(`Your site has ${n_(m.addresses, 'address', 'addresses')} that search engines and other sites may know. On the rebuild, ${m.same} ${m.same === 1 ? 'stays' : 'stay'} as ${m.same === 1 ? 'it is' : 'they are'} and ${m.page} more ${m.page === 1 ? 'goes to its' : 'go to their'} own new page; ${m.section} ${m.section === 1 ? 'goes' : 'go'} to the nearest section, ${m.home} to the home page, ${m.collapsed ? `${m.collapsed} ${m.collapsed === 1 ? 'shares' : 'share'} a rule with an address that differs only after "?", ` : ''}${ruled ? `and ${noRuleWords(m)}` : m.unasked ? '' : 'and none is left without a rule'}${m.unasked ? `${ruled ? `, as ${m.unasked === 1 ? 'does' : 'do'}` : 'and'} ${m.unasked} that the reading stopped before asking for${ruled ? '' : ` ${m.unasked === 1 ? 'gets' : 'get'} the "not found" page`}, until a full reading looks at ${m.unasked === 1 ? 'it' : 'them'}` : ''}. That is ${rulesWords(m)}. Each old address was asked of the draft served here: ${m.asPlanned} of ${m.checked} answered as planned.`);
  L.push('');

  // Answers.
  L.push('## What an AI assistant could find');
  L.push('');
  L.push(`Where the answer to each buyer question sits: on the home page or in the file a site writes for assistants (what an assistant reads first), only on a deeper page, or nowhere. The answers looked for are the facts we drew from your site; none is confirmed by you yet. No assistant was asked: this reads the pages as an assistant's web reader would.`);
  L.push('');
  L.push('| Question | Answer drawn from your site (unconfirmed) | Your site today | Draft rebuild |');
  L.push('|---|---|---|---|');
  for (const r of answers.rows) {
    const shown = r.facts.length ? r.facts.slice(0, 2).map((f) => cut(f.value, 60)).join('; ') + (r.facts.length > 2 ? `; and ${r.facts.length - 2} more` : '') : `— ${r.why}`;
    L.push(`| ${esc(r.question)} | ${esc(shown)} | ${PLACE[r.old.place]} | ${PLACE[r.draft.place]} |`);
  }
  L.push('');
  L.push(`Home page or assistant file: ${a.old.front} today, ${a.draft.front} on the rebuild. Deeper only: ${a.old.deeper} and ${a.draft.deeper}. Not found: ${a.old.none} and ${a.draft.none}. ${a.old.unknown} had nothing drawn from your site to look for.${run.oldLlms.state === 'none' ? ' Your site has no file written for assistants (/llms.txt); the rebuild writes one.' : ''}${run.draft.proofDrafted > run.draft.proofShown ? ` ${run.draft.proofDrafted - run.draft.proofShown} of the ${n_(run.draft.proofDrafted, 'line', 'lines')} of evidence drawn from your site (figures, client names, customers' words) ${run.draft.proofDrafted - run.draft.proofShown === 1 ? 'is' : 'are'} on no page of the draft yet; a published site shows each line only once you confirm it.` : ''}`);
  L.push('');

  // Still needed.
  L.push('## What we would still need from you');
  L.push('');
  L.push(`- **Confirm or correct the ${run.facts.drafted} facts we drew from your site.** Each is marked "From your old site, please confirm" in the facts file beside this report. Until you do, the rebuild can only be a draft.`);
  if (run.facts.missing.length) L.push(`- **Tell us what your site doesn't say:** ${listOf(run.facts.missing.map(partName))}.`);
  L.push('- **Your taste, your audience and your goals.** We drew none of them from your site: you tell us what you like and dislike, and we show you versions to choose from.');
  if (run.draft.unlinked) L.push(`- **Links to ${run.draft.unlinked} carried pages.** They keep your old words at their old addresses, but no page of the rebuild links to them yet. Until menus or an index reach them, they would cost a published site points and search standing.`);
  L.push('- **At go-live, both forms of your address** (with and without "www") must point at the new site, or the redirects of one of them break. Redirects match the address before any "?" only.');
  L.push('');

  // How.
  L.push('## How this was made');
  L.push('');
  const readLine = run.reading.reused ? `Reading your site took ${mins(run.reading.ms)} (${run.reading.requests} requests, one a second) on ${day(run.reading.endedAt)}. From that reading to this report took ${mins(run.ms)}.` : `From your address to this report took ${mins(run.ms)}, of which reading your site took ${mins(run.reading.ms)} (${run.reading.requests} requests, one a second).`;
  L.push(`${readLine} Your site's scores ${o.error ? 'are missing' : !run.options.oldScores ? `were read live on ${day(o.readAt)}` : `are from a scoring of ${day(o.readAt)}, not repeated for this report`}; the draft's on ${day(d.readAt)}. Both use the same scorecard: speed on up to ${run.options.speedPages} pages loaded as a phone, ${run.options.runs === 1 ? 'once' : `${run.options.runs} times`} each, on Lighthouse's own curves; schema, feeds, links and page basics from every page a link reaches (${o.pages ?? '-'} on your site, ${d.pages ?? '-'} on the draft).`);
  L.push('');
  if (partial) { L.push(partial); L.push(''); }
  L.push(`Every figure here is in the run's files: run.json (times, counts and where each comes from), scorecard.md, map.md, answers.json and facts.md.`);
  return `${L.join('\n')}\n`;
}

function listOf(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function partName(pointer) {
  return ({ '/buying/first_steps': 'how a new client starts, step by step, and how long each step takes', '/buying/pricing': 'what it costs', '/buying/contact': 'how to reach you', '/company/based_in': 'where you are based', '/proof': 'evidence you can show' })[pointer] || pointer.replace(/^\//, '').replace(/\//g, ' ').replace(/_/g, ' ');
}
