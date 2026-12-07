// One round of the review, as a folder of static files: the screen, and every version of the
// round built as a draft, each page with the small script that lets a person point at its parts.
//
//   round 1          the brief's directions, side by side; each can be chosen
//   round n after    the newest version of the chosen direction, which can be chosen, and the
//                    one before it, shown to compare (what changed since the last look), and
//                    the other directions of the first round, shown so that a whole set
//                    (colours, type, shapes, voice) can still be taken from one of them
//
// Each version says what it was as first shown (`origin`: its first screen, lists and home
// page's parts, from which the review counts its structural changes), and which parts its
// home page can take that it does not show (`addable`: the brief's content has them).
//
// Beside the folder: round.json, the round's definition, which our tooling sends to the review
// store to open the round (the store answers with each person's own link), and review.json,
// what the build found. Nothing here is sent anywhere: opening a round is its own step.
//
// The round also lists every fact the drafts mark "to confirm" (round.json's `facts`), with the
// pages it stands on: the decision-maker confirms, corrects or drops each before approving
// (src/facts.js), and the next build follows their answers (next-round.js).
//
// And it lists every fact the site's schema data lacks that only the company can give (round.json's
// `schema_facts`: its pages elsewhere, a case study's first day or author, who writes the articles),
// with what each costs on the schema score: the decision-maker gives each, or answers that there is
// none, before approving (src/schema-facts.js). One the brief says was answered so in an earlier
// round is listed still, with when, and approval does not wait on it again.
//
// Each version that can be chosen is also drawn with every layout change a line could ask of it,
// one change at a time, as the next build would make it (previews.js): the screen shows that
// drawing beside the line, before Accept. Its definition lists them (`previews`).
//
// A version's checks are the build's own record of the brief's rules, with the rules that need
// a browser counted in one (Playwright, where it is installed), as the check command counts
// them. A rule only a person can check goes to the decision-maker as a box to tick. A version
// is approved only once all of them hold; the review screen says which do not.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildSite, claimOutput, MARKER } from '../core/build.js';
import { pageForDisk } from '../core/handover.js';
import { loadSite } from '../core/foundation/load.js';
import { BuildError } from '../core/foundation/util.js';
import { countVerdict } from '../core/foundation/rules.js';
import { pointAt, sayValue, answersAt } from './src/facts.js';
import { statedByProof } from '../core/foundation/unconfirmed.js';
import { tasteLeaves } from '../core/theme/resolve.js';
import { parseVersion, roundsOf } from '../core/theme/versions.js';
import { directionsBuilt } from '../core/theme/samples.js';
import { looksOf } from '../core/theme/structure.js';
import { cannotBuild, choicesFor } from './src/cannot-build.js';
import { SETTLED } from './src/outcome.js';
import { drawPreviews, openDrawer } from './previews.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// The pages a person is shown first, one of each kind, in this order. Every page of a version
// is in the folder, and a link followed inside a page leads to it; these are the ones the
// screen's page list offers, and the ones a mark can be made on.
const KINDS = ['home', 'service', 'page', 'case_study', 'article', 'about', 'contact', 'landing'];
const MAX_PAGES = 8;
// Files a host reads, and the scripts that send a form or keep a visitor's choices: a version
// shown for review sends nothing and keeps nothing (core/handover.js does the same).
const FOR_A_HOST = new Set(['_headers', '_redirects']);
const SCRIPT_FILE = /^assets\/(?:forms|consent|campaign)\.[0-9a-f]+\.js$/;
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const keepFile = (f) => !FOR_A_HOST.has(f) && !SCRIPT_FILE.test(f);
// The files of a version's build that go into the round's folder.
function keptOf(built) {
  return fs.readdirSync(built.pub, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.relative(built.pub, path.join(e.parentPath, e.name)).split(path.sep).join('/')).filter(keepFile);
}

// The parts of a built page that can be marked, in the order they stand: the header, each
// section, an article's own text, the footer. The frame script finds the same ones.
export function partsOf(html) {
  const found = [];
  const at = (re, name) => { for (const m of html.matchAll(re)) found.push([m.index, typeof name === 'function' ? name(m) : name]); };
  at(/<header\b[^>]*\bclass="[^"]*\bsite-header\b/g, 'header');
  at(/\bdata-section="([A-Za-z0-9_-]{1,64})"/g, (m) => m[1]);
  at(/<main\b[^>]*>\s*<article\b/g, 'body');
  at(/<footer\b[^>]*\bclass="[^"]*\bsite-footer\b/g, 'footer');
  return [...new Set(found.sort((a, b) => a[0] - b[0]).map(([, n]) => n))].slice(0, 40);
}

// The brief as it stood before round `n` was shown: its later rounds, its choice (for round 1)
// and its approval left out. To look at an earlier round again; the outcome of such a round is
// not applied to a brief that has moved on (next-round.js refuses it).
export function briefAsOf(brief, n) {
  const a = brief.approval || {};
  const rounds = (a.rounds || []).filter((r) => r.n < n);
  const keep = { state: rounds.length || n > 1 ? 'direction_chosen' : 'brief_confirmed', ...(a.brief_confirmed_by ? { brief_confirmed_by: a.brief_confirmed_by } : {}) };
  if (keep.state === 'direction_chosen' && a.chosen_direction) keep.chosen_direction = a.chosen_direction;
  if (rounds.length) keep.rounds = rounds;
  // The choices made for must-haves we can't build, as they stood when the round before it was
  // decided: the round that round kept, whatever was chosen since.
  const chosen = rounds.at(-1)?.cannot_build ?? [];
  if (chosen.length) keep.cannot_build = chosen;
  if (keep.state === 'direction_chosen' && !keep.chosen_direction) keep.state = 'brief_confirmed';
  return { ...brief, status: 'directions_shown', approval: keep };
}

// Which versions a round shows, and its number.
export function roundPlan(brief) {
  const a = brief.approval || {};
  if (a.state === 'approved') throw new BuildError(`The brief is approved, as version ${a.approved_version}. A review round comes before approval; to look at an earlier round again, name it (--as-of-round)`);
  const n = Math.max(0, ...(a.rounds || []).map((r) => r.n)) + 1;
  const all = brief.directions || [];
  if (!all.length) throw new BuildError('The brief has no directions to review');
  // Round 1 shows the directions that the round of sample first screens kept (all of them where
  // there was none).
  if (!a.chosen_direction) return { n, versions: directionsBuilt(brief).map((d) => ({ id: d.id, direction: d.id, choosable: true })) };
  const dir = a.chosen_direction;
  if (!all.some((d) => d.id === dir)) throw new BuildError(`The brief's chosen direction "${dir}" is not one of its directions`);
  const made = roundsOf(brief, dir).map((r) => r.version);
  const newest = made.at(-1) ?? dir;
  const before = made.length ? (made.at(-2) ?? dir) : null;
  const shown = [{ id: newest, direction: dir, choosable: true }, ...(before ? [{ id: before, direction: dir, choosable: false, compare_of: newest }] : [])];
  // The other directions of the first round, to take a set from (the store takes six at most).
  const earlier = directionsBuilt(brief).filter((d) => d.id !== dir).slice(0, 6 - shown.length).map((d) => ({ id: d.id, direction: d.id, choosable: false, earlier: true }));
  return { n, versions: [...shown, ...earlier] };
}

// What a version was as first shown: its direction's first screen and lists as drawn, and its
// home page's order, from which the review counts the version's structural changes.
function originOf(directionManifest) {
  return { looks: looksOf(directionManifest.theme.structure), section_order: directionManifest.theme.section_order };
}

// The changes the rounds before accepted and built for this version, oldest first, each with
// the round that accepted it: its settings, its arrangement and its home page's order. A line
// that would put one back is held for the decision-maker, as a choice between the two
// (lines.js). Records a person makes name no setting, and are not among them. A change the
// decision-maker made by choosing between the two is marked settled: one that would put it
// back again is a reopening for the team alone.
export function historyOf(brief, versionId) {
  const v = parseVersion(brief, versionId);
  if (!v || !v.round) return [];
  const order = (c) => c.setting !== '/section_order' || (Array.isArray(c.from) && Array.isArray(c.to));
  return roundsOf(brief, v.direction, v.round).flatMap((r) => (r.changes || [])
    .filter((c) => typeof c.setting === 'string' && c.setting.startsWith('/') && 'to' in c && order(c))
    .map((c) => ({ round: r.n, setting: c.setting, from: c.from ?? null, to: c.to, what: String(c.what || `A change to the ${c.setting === '/section_order' ? 'order of the home page' : 'settings'}`).slice(0, 600), ...(String(c.what || '').startsWith(SETTLED) ? { settled: true } : {}) })))
    .slice(-HISTORY_MAX);
}
export const HISTORY_MAX = 80;

// The parts the home page can take that this version does not show: the brief's content has
// them, or the direction's own order named them.
function addableOf(brief, direction, order) {
  const known = new Set([...(brief.content?.home_sections || []).map((s) => s.type), ...(direction.section_order || [])]);
  return [...known].filter((t) => t !== 'hero' && !(order || []).includes(t));
}

// The pages offered, read from one version's build.
function pagesOf(manifest, pub) {
  const picked = [];
  for (const kind of KINDS) {
    const p = manifest.pages.find((x) => x.kind === kind);
    if (p && picked.length < MAX_PAGES) picked.push(p);
  }
  return picked.map((p) => ({ path: p.path, title: p.title, kind: p.kind, parts: partsOf(fs.readFileSync(path.join(pub, p.file), 'utf8')) }));
}

// The rules that need a browser, counted on every page at a phone's width, as bin/check.js does.
async function browserRules(built, rules, playwright) {
  const wanted = rules.filter((r) => r.result === 'browser');
  if (!wanted.length || !playwright) return;
  const { startServer } = await import('../check/server.js');
  const server = await startServer({ dir: built.out, withLeadStore: false });
  const browser = await playwright.chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    // A page shown here asks no host but this one.
    await ctx.route(/^(?!http:\/\/127\.0\.0\.1[:/])/, (route) => route.abort());
    const page = await ctx.newPage();
    const seen = new Map(wanted.map((r) => [r, { on: 0, home: false, bad: null }]));
    const pages = built.manifest.pages.filter((p) => p.kind !== 'notfound');
    for (const p of pages) {
      await page.goto(`${server.url}${p.path}`, { waitUntil: 'load' });
      for (const [r, c] of seen) {
        const n = await page.locator(r.target).count().catch((e) => { c.bad = String(e.message).split('\n')[0]; return 0; });
        if (n) { c.on += 1; if (p.kind === 'home') c.home = true; }
      }
    }
    for (const [r, c] of seen) {
      if (c.bad) { r.result = 'person'; r.detail = `the browser could not read the rule's test "${r.target}", so a person checks it`; continue; }
      const v = countVerdict(r, c.on, pages.length, c.home);
      r.result = v.result;
      r.detail = `"${r.target}" is on ${c.on} of ${pages.length} pages; ${v.need}`;
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

// What a version's approval needs, from its build.
//
// A must-have no site built here can ever have (src/cannot-build.js) is neither a failure nor a
// box to tick: it is listed under `cannot`, with why and what we can do instead, and the
// decision-maker chooses for each before approving. A must-not stays a box to tick, marked as
// one (`list`), which confirms that the thing is absent.
function checksOf(built, rules) {
  const cannot = rules.filter((r) => r.list === 'must_have' && ['person', 'fail'].includes(r.result) && cannotBuild(r)).map((r) => ({ id: r.id, text: r.text, ...cannotBuild(r) }));
  const out = new Set(cannot.map((r) => r.id));
  const of = (list) => rules.filter((r) => r.list === list && !out.has(r.id));
  const unsure = (r) => r.result === 'browser';
  const reasons = [];
  for (const r of rules) {
    if (out.has(r.id)) continue;
    if (r.result === 'fail') reasons.push(`${r.list === 'must_have' ? 'Must have' : 'Must not'}: "${r.text}" does not hold (${r.detail})`);
    if (unsure(r)) reasons.push(`"${r.text}" needs a browser to test, and none was at hand when this round was built`);
  }
  // A fact the client's own cleared lines state whole waits for nobody (statedByProof).
  const waiting = (built.waiting || []).filter((f) => f.state === 'confirm_first' && !statedByProof(f)).map((f) => f.what);
  return {
    must_haves_met: of('must_have').every((r) => r.result === 'pass' || r.result === 'person'),
    must_nots_clear: of('must_not').every((r) => r.result === 'pass' || r.result === 'person'),
    proof_confirmed: waiting.length === 0,
    reasons, waiting,
    // What only a person can check: the decision-maker ticks each, for this version.
    human: rules.filter((r) => r.result === 'person' && !out.has(r.id)).map((r) => ({ id: r.id, list: r.list, text: r.text })),
    cannot,
    rules: rules.map((r) => ({ id: r.id, list: r.list, text: r.text, result: r.result })),
  };
}

// The choices the brief keeps for must-haves we can't build, made in an earlier round, that this
// round starts from: the decision-maker is not asked again, and may change each. A choice is
// carried only while it still fits: the must-have says the same words, the way chosen is still
// offered for it, and the one who chose still decides (a new decision-maker chooses again, as the
// store has them do within a round).
export function carriedChoices(brief, definition) {
  const decider = definition.people.find((p) => p.decider)?.id;
  const offered = new Map(definition.versions.filter((v) => v.choosable).flatMap((v) => v.checks.cannot || []).map((r) => [r.id, r]));
  return (brief.approval?.cannot_build || []).filter((c) => {
    const r = offered.get(c.rule);
    return r && r.text === c.text && c.by === decider && c.round < definition.n && choicesFor(r).some((x) => x.id === c.choice);
  }).map((c) => ({ rule: c.rule, choice: c.choice, by: c.by, at: c.at, round: c.round }));
}

// What the schema data of the round's drafts lacks that only the company can give, once for the
// round (the versions differ in look, not in facts), with what each costs. One the brief records
// as not given at an earlier round says so, and the round does not wait on it again.
export function schemaFactsFor(brief, versions) {
  const built = (versions.find((v) => v.def.choosable) || versions[0])?.built;
  const told = brief.approval?.facts_not_given || [];
  return (built?.schemaFacts?.missing || []).map((f) => {
    const was = told.find((t) => t.fact === f.fact && (t.proof ?? null) === (f.proof ?? null));
    return { ...f, ...(was ? { not_given: { by: was.by, at: was.at, round: was.round } } : {}) };
  });
}

// What the drafts mark "to confirm", once for the round: each fact that waits for the company,
// as the brief or the settings word it, and where each version's draft marks it.
export function factsOf(brief, settings, versions, stated = statedOf(brief, settings, versions)) {
  // A fact the round shows as stated is not asked. One the rule calls stated but that cannot be
  // shown so (no entry, no line to quote) is asked like any other, never left out of both.
  const said = new Set(stated.map((f) => f.id));
  const facts = [];
  const where = (id) => {
    const on = new Set();
    for (const { built } of versions) {
      for (const m of built.manifest.unconfirmed?.marked || []) {
        if (m.fact !== id) continue;
        on.add(built.manifest.pages.find((p) => p.file === m.file)?.path ?? m.file.split('/').pop());
      }
    }
    return [...on].slice(0, 40);
  };
  for (const f of versions[0]?.built.waiting || []) {
    if (f.state !== 'confirm_first' || said.has(`settings:${f.id}`)) continue;
    if (f.origin === 'proof') {
      const line = brief.proof.find((p) => p.id === f.id);
      facts.push({ id: f.id, from: 'proof', kind: line.type, says: line.text, may: ['confirm', 'correct', 'drop'], on: where(f.id) });
    } else if (f.origin === 'person') {
      const person = (settings.people || []).find((p) => `person:${p.id}` === f.id);
      facts.push({ id: f.id, from: 'person', kind: 'person', says: [person.name, person.job_title].filter(Boolean).join(', '), may: ['confirm', 'drop'], on: where(f.id) });
    } else if (f.origin === 'settings') {
      const entry = (settings.unconfirmed || []).find((e) => e.id === f.id);
      // A fact the brief holds and nobody at the client has said yet (one drawn from their old
      // site): shown as the brief has it, where it was drawn from, and answered in the brief.
      const may = entry.field ? answersAt(brief, entry.field) : null;
      if (may) facts.push({ id: `settings:${f.id}`, from: 'settings', kind: 'old_site_fact', says: sayValue(pointAt(brief, entry.field).value).slice(0, 1200) || entry.words.join(' · '), may, on: where(f.id), field: entry.field, ...(entry.source ? { source: entry.source } : {}) });
      else facts.push({ id: `settings:${f.id}`, from: 'settings', kind: 'fact', says: entry.words.join(' · '), may: ['confirm', 'drop'], on: where(f.id), ...(entry.source ? { source: entry.source } : {}) });
    }
  }
  return facts;
}

// What a draft drew in and the client has said already: a fact of its own (a year drafted from
// their old site) that a line of their proof, cleared to show, states whole, by the build's own
// rule (statedByProof). Nobody is asked for it again: the round shows it as confirmed by that
// line, in the line's own words. A fact with anything left that waits is asked, in factsOf.
export function statedOf(brief, settings, versions) {
  const stated = [];
  for (const f of versions[0]?.built.waiting || []) {
    const lines = f.state === 'confirm_first' ? statedByProof(f) : null;
    if (!lines) continue;
    const entry = (settings.unconfirmed || []).find((e) => e.id === f.id);
    if (!entry) continue;
    const at = entry.field ? pointAt(brief, entry.field) : null;
    const by = lines.map((id) => brief.proof.find((p) => p.id === id)).filter(Boolean).map((p) => ({ id: p.id, says: p.text.slice(0, 1200) }));
    if (!by.length) continue;
    stated.push({ id: `settings:${f.id}`, says: ((at && sayValue(at.value)) || entry.words.join(' · ')).slice(0, 1200), by, ...(at ? { field: entry.field } : {}), ...(entry.source ? { source: entry.source } : {}) });
  }
  return stated;
}

// The site's own policy for one version's pages, with what the review changes: its pages may
// be shown in the review's frames, run no script but the review's own, and send nothing.
// `styles`: hashes of more inline styles to allow (a version's drawings, each with its own).
function framedPolicy(headers, styles = []) {
  const csp = /^\s*Content-Security-Policy:\s*(.+)$/m.exec(headers || '')?.[1] ?? "default-src 'self'; style-src 'self'; img-src 'self' data:";
  const set = (policy, name, value) => {
    const parts = policy.split(';').map((s) => s.trim()).filter(Boolean).filter((s) => s.split(/\s+/)[0] !== name);
    return [...parts, `${name} ${value}`].join('; ');
  };
  let p = csp;
  for (const [name, value] of [['script-src', "'self'"], ['connect-src', "'none'"], ['form-action', "'none'"], ['frame-ancestors', "'self'"], ['base-uri', "'none'"], ['object-src', "'none'"]]) p = set(p, name, value);
  const style = p.split(';').map((x) => x.trim()).find((x) => x.split(/\s+/)[0] === 'style-src');
  const more = [...new Set(styles)].filter((x) => /^'sha256-[A-Za-z0-9+/=]{44}'$/.test(x) && !style?.split(/\s+/).includes(x));
  if (style && more.length) p = set(p, 'style-src', [...style.split(/\s+/).slice(1), ...more].join(' '));
  return p;
}

const SCREEN_POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function screenPage(company, n) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${esc(company)}: review, round ${n}</title>
<link rel="stylesheet" href="/_review/screen.css">
<script src="/_review/screen.js" defer></script>
</head>
<body>
<div id="app"><main class="empty"><h1>${esc(company)}: review, round ${n}</h1><p>Opening your review…</p></main></div>
<div id="live" class="sr" aria-live="polite"></div>
<noscript><p class="empty">The review needs JavaScript to keep your marks.</p></noscript>
</body>
</html>
`;
}

// Build a round's folder.
//   siteDir     the site's folder (its brief and content)
//   outDir      the folder to write: new, empty, or one an earlier build wrote
//   asOfRound   look at an earlier round again: the brief as it stood before that round
//   browser     false to leave the rules that need a browser untested (they then hold approval back)
//   previews    false to leave out the drawings of layout changes (the screen then shows such a
//               line as its words alone, as it did before they were drawn)
export async function buildReview({ siteDir, outDir, asOfRound, browser = true, previews = true, quiet = false } = {}) {
  const site = path.resolve(siteDir);
  const input = loadSite(site, { allowDraft: true });
  let brief = input.brief;
  const siteId = path.basename(site).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 64);
  if (!NAME.test(siteId)) throw new BuildError(`The site folder's name "${path.basename(site)}" cannot name a round`);
  const out = claimOutput(outDir, site);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-website-review-'));
  let drawer = null;
  try {
    let from = site;
    if (asOfRound != null) {
      if (!Number.isInteger(asOfRound) || asOfRound < 1) throw new BuildError('--as-of-round takes a round\'s number, from 1');
      brief = briefAsOf(brief, asOfRound);
      // The generator reads the brief from the site's folder: the brief as it stood goes into a copy.
      from = path.join(work, 'site');
      fs.cpSync(site, from, { recursive: true, filter: (src) => !/[\\/](?:node_modules|\.git|\.publisher-state)$/.test(src) });
      fs.writeFileSync(path.join(from, 'brief.json'), `${JSON.stringify(brief, null, 2)}\n`);
    }
    const plan = roundPlan(brief);
    if (asOfRound != null && plan.n !== asOfRound) throw new BuildError(`The brief has no round ${asOfRound} to look at again: its next round is ${plan.n}`);
    // Playwright, where it is installed: found the way the check finds it.
    let playwright = null;
    if (browser) { try { playwright = createRequire(import.meta.url)('playwright'); } catch { /* not installed: the rules wait */ } }

    // What a round may not change without the decision-maker reopening it: what the brief locked,
    // and the fields its people settled between them.
    const locked = [...new Set([
      ...Object.entries(tasteLeaves(brief.taste || {})).filter(([, node]) => node.locked).map(([p]) => p),
      ...(brief.conflicts || []).filter((c) => c.resolution?.state === 'settled' && /^\/taste\//.test(c.field)).map((c) => c.field),
    ])].sort();
    const versions = [];
    const builtAs = new Map();
    // The drawings build on threads of their own while the next version builds here.
    drawer = previews ? openDrawer({ siteDir: from, work }) : null;
    const drawing = [];
    const build = async (id) => {
      if (!builtAs.has(id)) builtAs.set(id, await buildSite({ siteDir: from, outDir: path.join(work, 'v', id), direction: id, draft: true, quiet: true }));
      return builtAs.get(id);
    };
    for (const v of plan.versions) {
      const built = await build(v.id);
      const rules = built.manifest.rules.map((r) => ({ ...r }));
      await browserRules(built, rules, playwright);
      const d = (brief.directions || []).find((x) => x.id === v.direction);
      versions.push({
        def: {
          id: v.id, direction: v.direction, name: d.name, idea: d.organising_idea, first_five_seconds: d.first_five_seconds,
          // Why there is one version to look at, where the merge made one alone: shown on the screen.
          ...(d.only_one?.why && plan.versions.length === 1 ? { only_one: d.only_one.why } : {}),
          choosable: v.choosable, ...(v.compare_of ? { compare_to: v.compare_of } : {}), ...(v.earlier ? { earlier: true } : {}),
          settings: built.manifest.theme.settings, section_order: built.manifest.theme.section_order,
          looks: looksOf(built.manifest.theme.structure), arrangement: built.manifest.theme.arrangement || {},
          origin: originOf((await build(v.direction)).manifest),
          addable: addableOf(brief, d, built.manifest.theme.section_order),
          ...(historyOf(brief, v.id).length ? { history: historyOf(brief, v.id) } : {}),
          pages: pagesOf(built.manifest, built.pub), checks: checksOf(built, rules),
        },
        built,
      });
      // Each layout change a line could ask of a version that can be chosen, drawn.
      const x = versions.at(-1);
      if (drawer && v.choosable) {
        const origin = new URL(built.pages[0].url).origin;
        const drew = drawPreviews({ drawer, brief, work, n: plan.n, def: x.def, kept: keptOf(built), locked: new Set(locked), partsOf, keep: keepFile, forDisk: (html, file, has) => pageForDisk(html, file, has, origin) })
          .then((drawn) => { x.def.previews = drawn.previews; x.drawn = drawn; });
        drew.catch(() => {}); // awaited below; a build that stops first leaves it unread
        drawing.push(drew);
      }
    }
    await Promise.all(drawing);
    await drawer?.close();
    drawer = null;
    const paths = versions.map((x) => x.def.pages.map((p) => p.path).join());
    if (new Set(paths).size > 1) throw new BuildError('The versions of this round do not have the same pages, so they cannot be compared page by page');

    const rules = [...(brief.must_haves || []).map((r) => ({ ...r, list: 'must_have' })), ...(brief.must_nots || []).map((r) => ({ ...r, list: 'must_not' }))]
      .map((r) => ({ id: r.id, list: r.list, text: r.text, check: r.check }));
    const people = (brief.stakeholders || []).filter((s) => s.status !== 'passed_over').map((s) => ({ id: s.id, role: s.role, decider: s.is_decider === true }));
    if (people.filter((p) => p.decider).length !== 1) throw new BuildError('The brief must name exactly one decision-maker (is_decider) among the people who review');
    const siteSettings = JSON.parse(fs.readFileSync(path.join(from, 'site.json'), 'utf8'));
    // A drafted fact the client's own cleared line states whole is shown as stated, not asked.
    const stated = statedOf(brief, siteSettings, versions);
    const definition = {
      site: siteId, brief_id: brief.brief_id, company: brief.company?.name ?? siteId, n: plan.n,
      versions: versions.map((x) => x.def), people, locked, rules,
      conflicts_open: (brief.conflicts || []).filter((c) => (c.resolution?.state ?? 'open') === 'open').length,
      facts: factsOf(brief, siteSettings, versions, stated),
      schema_facts: schemaFactsFor(brief, versions),
    };
    if (stated.length) definition.stated = stated;
    const carried = carriedChoices(brief, definition);
    if (carried.length) definition.cannot_chosen = carried;

    // The folder: written whole, then put in place.
    fs.rmSync(out, { recursive: true, force: true });
    const write = (rel, data) => { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
    write(MARKER, 'Written by a build of a review round, which empties this folder each time it builds.\n');
    write('round.json', `${JSON.stringify(definition, null, 2)}\n`);
    write('public/index.html', screenPage(definition.company, plan.n));
    for (const f of ['screen.js', 'screen.css', 'frame.js', 'frame.css', 'preview.js', 'preview.css']) write(`public/_review/${f}`, fs.readFileSync(path.join(here, 'screen', f)));
    const headers = [
      '# The review screen: it runs its own script and asks only its own host.',
      ...['/', '/index.html', '/_review/*'].flatMap((p) => [p, `  Content-Security-Policy: ${SCREEN_POLICY}`, '  X-Content-Type-Options: nosniff', '  Referrer-Policy: no-referrer', '  X-Robots-Tag: noindex, nofollow', '  Cache-Control: no-store']),
    ];
    const found = [];
    for (const { def, built, drawn } of versions) {
      const kept = keptOf(built);
      const has = (f) => kept.includes(f);
      const origin = new URL(built.pages[0].url).origin;
      for (const f of kept) {
        const data = fs.readFileSync(path.join(built.pub, f));
        write(`public/v/${def.id}/${f}`, /\.html?$/.test(f) ? pageForDisk(data.toString('utf8'), f, has, origin).replace('</head>', '<script src="/_review/frame.js" defer></script>\n</head>') : data);
      }
      // The drawings of its layout changes, and what they need that its own pages do not.
      for (const [f, data] of drawn?.files || []) write(`public/v/${def.id}/${f}`, data);
      // The version as it is now, drawn the same way: the other side of a line that puts back what
      // an earlier round accepted (keep, or change). The part to mark comes in the address.
      if (drawn?.previews.some((p) => p.path) && kept.includes('index.html')) {
        const home = pageForDisk(fs.readFileSync(path.join(built.pub, 'index.html'), 'utf8'), 'index.html', has, origin);
        write(`public/v/${def.id}/preview-as-is.html`, home.replace(/<html\b/, `<html data-preview-says="${def.name.replace(/[&"<>]/g, '')} as it is now: what keeping it gives."`).replace('</head>', '<script src="/_review/preview.js" defer></script>\n</head>'));
      }
      const own = fs.existsSync(path.join(built.pub, '_headers')) ? fs.readFileSync(path.join(built.pub, '_headers'), 'utf8') : '';
      headers.push('', `# Version ${def.id}: the site's own policy, shown in the review's frames, sending nothing.`, `/v/${def.id}/*`, `  Content-Security-Policy: ${framedPolicy(own, drawn?.styles)}`, '  X-Content-Type-Options: nosniff', '  Referrer-Policy: no-referrer', '  X-Robots-Tag: noindex, nofollow');
      found.push({ version: def.id, name: def.name, choosable: def.choosable, pages: def.pages.length, draft_mark: built.manifest.draft_mark, checks: { must_haves_met: def.checks.must_haves_met, must_nots_clear: def.checks.must_nots_clear, proof_confirmed: def.checks.proof_confirmed, human: def.checks.human.length, cannot_build: def.checks.cannot.map((r) => r.text), reasons: def.checks.reasons, waiting: def.checks.waiting }, ...(drawn ? { drawn: drawn.previews.filter((p) => p.path).length, not_drawn: drawn.failed } : {}), warnings: built.warnings });
    }
    write('public/_headers', `${headers.join('\n')}\n`);
    const record = { round: plan.n, site: siteId, brief_id: brief.brief_id, as_of_round: asOfRound ?? null, browser_rules: playwright ? 'counted in a browser' : 'not tested: no browser', versions: found, people: people.map((p) => ({ id: p.id, role: p.role, decider: p.decider })), facts: definition.facts.map((f) => ({ id: f.id, from: f.from, on: f.on })), schema_facts: definition.schema_facts.map((f) => ({ id: f.id, cost: f.cost, ...(f.not_given ? { not_given: f.not_given } : {}) })), ...(definition.stated ? { stated: definition.stated.map((f) => ({ id: f.id, by: f.by.map((l) => l.id) })) } : {}) };
    write('review.json', `${JSON.stringify(record, null, 2)}\n`);
    if (!quiet) {
      console.log(`Built round ${plan.n} of the review of ${definition.company}: ${versions.map((x) => `${x.def.id} (${x.def.name}${x.def.choosable ? '' : x.def.earlier ? ', shown earlier' : ', to compare'})`).join(', ')} -> ${path.relative(process.cwd(), out) || out}`);
      for (const f of found) if (f.checks.reasons.length || f.checks.waiting.length) console.log(`  ${f.version}: approval waits on ${[...f.checks.reasons, ...f.checks.waiting.map((w) => `${w}, to confirm`)].join('; ')}`);
      const ask = definition.schema_facts.filter((f) => !f.not_given);
      if (ask.length) console.log(`  approval asks the client for ${ask.length} fact${ask.length === 1 ? '' : 's'} only the company can give, worth about ${Math.round(ask.reduce((n, f) => n + f.cost, 0) * 10) / 10} points of the schema score: ${ask.map((f) => f.id).join(', ')}`);
    }
    return { out, definition, record };
  } finally {
    await drawer?.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}
