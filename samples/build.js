// A round of sample first screens, as a folder of static files: the screen each person opens
// from their own link, and every sample, each the top of a home page.
//
// A sample is the generator's own draft of the site's home page, for one direction or for one
// direction with one thing changed (plan.js), cut to its first screen: the draft strip, the
// header, the first screen and the section after it. So a sample holds only what the brief and
// the site's own words hold, with every fact that waits marked "to confirm", as in any draft;
// nothing is drawn for it alone. A direction with one thing changed is built as the generator
// builds a version of a direction (core/theme/versions.js): the direction with a change on top.
//
// Beside the folder: round.json, the round's definition, which our tooling sends to the store to
// open the round (the store answers with each person's own link), and samples.json, what the
// build found. Nothing is sent anywhere here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildSite, claimOutput, MARKER } from '../core/build.js';
import { pageForDisk } from '../core/handover.js';
import { loadSite, tokenTable } from '../core/foundation/load.js';
import { BuildError } from '../core/foundation/util.js';
import { effectiveSettings } from '../core/theme/resolve.js';
import { planSamples, describe, changeWords, ASPECTS } from './src/plan.js';
import { NAME } from './src/vocab.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FOR_A_HOST = new Set(['_headers', '_redirects']);
const SCRIPT_FILE = /^assets\/(?:forms|consent|campaign)\.[0-9a-f]+\.js$/;
const LETTERS = 'ABCDEFGHIJKL';

// The settings of a direction, as one digest: the outcome is applied only to a brief whose
// directions still stand as the samples showed them.
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
export const directionDigest = (brief, d) => createHash('sha256').update(canon(effectiveSettings(brief, d).settings)).digest('hex').slice(0, 16);

// The top of a home page: the draft strip, the header, the first screen and the section after
// it, with what the build sets beside that section (a quotation under it). Every section of a
// home page stands in its main element, one after the other, each marked with data-section;
// anything else is refused rather than cut by a guess.
export function firstScreen(html, label) {
  const main = /<main\b[^>]*>/.exec(html);
  const end = html.indexOf('</main>');
  if (!main || end < 0) throw new BuildError('The home page has no main element to cut a first screen from');
  const inner = html.slice(main.index + main[0].length, end);
  const starts = [...inner.matchAll(/<section\b[^>]*>/g)];
  const marked = starts.filter((m) => /\sdata-section="[A-Za-z0-9_-]+"/.test(m[0]));
  if (!marked.length || marked.length !== starts.length || !/^\s*$/.test(inner.slice(0, starts[0].index))) throw new BuildError('The home page\'s main element is not a list of marked sections, so its first screen cannot be cut from it');
  // Each section closes before the next opens: before the nth start stand n closings.
  for (let i = 1; i < starts.length; i++) if ((inner.slice(0, starts[i].index).match(/<\/section>/g) || []).length !== i) throw new BuildError('A section of the home page holds another, so its first screen cannot be cut from it');
  const keep = starts.length > 2 ? inner.slice(0, starts[2].index) : inner;
  let page = html.slice(0, main.index + main[0].length) + keep + html.slice(end);
  // No footer: a sample is the top of the page.
  page = page.replace(/<footer\b[^>]*\bclass="[^"]*\bsite-footer\b[\s\S]*?<\/footer>\n?/, '');
  // The strip's line names the sample, never the direction: people react to what they see.
  page = page.replace(/<p class="draft-strip__mark">[\s\S]*?<\/p>/, `<p class="draft-strip__mark">Draft · ${label}</p>`);
  return { html: page, sections: marked.slice(0, 2).map((m) => /data-section="([^"]+)"/.exec(m[0])[1]) };
}
// How many pictures a first screen shows: a contrast of pictures that changes none is no contrast.
const pictures = (html) => (html.match(/<(?:img|svg)\b/g) || []).length;
const mainOf = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));

const SCREEN_POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function screenPage(company) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${esc(company)}: first screens</title>
<link rel="stylesheet" href="/_samples/screen.css">
<script src="/_samples/screen.js" defer></script>
</head>
<body>
<div id="app"><main class="empty"><h1>${esc(company)}: first screens</h1><p>Opening your samples…</p></main></div>
<div id="live" class="sr" aria-live="polite"></div>
<noscript><p class="empty">The samples need JavaScript to keep your marks.</p></noscript>
</body>
</html>
`;
}
// A sample's own policy: its inline styles (the build's own, by their hashes), its own pictures,
// no script, nothing sent, shown only in the screen's frames.
function samplePolicy(headers) {
  const csp = /^\s*Content-Security-Policy:\s*(.+)$/m.exec(headers || '')?.[1] ?? "default-src 'self'; style-src 'self'; img-src 'self' data:";
  const set = (policy, name, value) => [...policy.split(';').map((s) => s.trim()).filter(Boolean).filter((s) => s.split(/\s+/)[0] !== name), `${name} ${value}`].join('; ');
  let p = csp;
  for (const [name, value] of [['script-src', "'none'"], ['connect-src', "'none'"], ['form-action', "'none'"], ['frame-ancestors', "'self'"], ['base-uri', "'none'"], ['object-src', "'none'"]]) p = set(p, name, value);
  return p;
}

// The order and the letters: fixed by the brief, so that every person and every report says
// "Sample C" of the same sample, and mixed, so that the first is not always the brief's favourite.
const order = (briefId, id) => createHash('sha256').update(`${briefId}\0${id}`).digest('hex');

// The brief as it stood before the first look: settled, with no direction chosen yet. For a look
// at a round of a brief that has moved on since, like the sample site's, which is approved.
export function beforeTheFirstLook(brief) {
  const { approval, sample_round: _round, ...rest } = brief;
  return { ...rest, status: 'ready' };
}
// A round of samples comes after the merge has settled every disagreement, and before any version
// is shown: the reactions decide which directions are built.
export function sampleRoundProblem(brief) {
  if (brief.sample_round) return 'The brief already holds the outcome of its sample round. A second round starts from a brief without one';
  if (brief.status !== 'ready') return `The brief's status is "${brief.status}". A round of sample first screens comes after the merge has settled every disagreement (status "ready") and before any version is shown`;
  const a = brief.approval;
  if (a && (!['not_started', 'brief_confirmed'].includes(a.state) || a.chosen_direction || a.rounds?.length)) return 'The first look has begun: a direction is chosen, or a round of the review has worked on one. The samples come before it';
  return null;
}

// Build a round's folder.
//   siteDir           the site's folder (its brief and content)
//   outDir            the folder to write: new, empty, or one an earlier build wrote
//   beforeFirstLook   draw the samples from the brief as it stood before the first look
export async function buildSamples({ siteDir, outDir, beforeFirstLook = false, quiet = false } = {}) {
  const site = path.resolve(siteDir);
  const input = loadSite(site, { allowDraft: true });
  const brief = beforeFirstLook ? beforeTheFirstLook(input.brief) : input.brief;
  const refused = sampleRoundProblem(brief);
  if (refused) throw new BuildError(refused);
  const siteId = path.basename(site).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 64);
  if (!NAME.test(siteId)) throw new BuildError(`The site folder's name "${path.basename(site)}" cannot name a round`);
  const table = tokenTable();
  const plan = planSamples(brief, table);
  const out = claimOutput(outDir, site);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-website-samples-'));
  try {
    // The generator reads the brief from the site's folder: each sample's brief goes into a copy.
    const from = path.join(work, 'site');
    fs.cpSync(site, from, { recursive: true, filter: (src) => !/[\\/](?:node_modules|\.git|\.publisher-state)$/.test(src) });
    let n = 0;
    const build = async (direction, changes) => {
      const d = brief.directions.find((x) => x.id === direction);
      const eff = effectiveSettings(brief, d).settings;
      const list = Object.entries(changes);
      // A direction with changes is built as a version of it: the direction with one round of changes on top.
      const approval = list.length
        ? { state: 'direction_chosen', chosen_direction: direction, rounds: [{ n: 1, version: `${direction}-r1`, changes: list.map(([setting, to]) => ({ setting, from: eff[setting], to, what: 'A sample of the round of first screens', asked_by: 'samples' })) }] }
        : { state: 'brief_confirmed' };
      fs.writeFileSync(path.join(from, 'brief.json'), `${JSON.stringify({ ...brief, status: 'ready', approval }, null, 2)}\n`);
      n += 1;
      return buildSite({ siteDir: from, outDir: path.join(work, 'b', String(n)), direction: list.length ? `${direction}-r1` : direction, draft: true, quiet: true });
    };

    const made = [];
    const notes = [...plan.notes];
    for (const s of plan.own) {
      const built = await build(s.direction, {});
      made.push({ direction: s.direction, changes: {}, built, home: fs.readFileSync(path.join(built.pub, 'index.html'), 'utf8') });
    }
    for (const c of plan.contrasts) {
      let done = false;
      for (const o of c.options) {
        let built;
        try { built = await build(o.direction, o.changes); } catch (e) {
          if (!(e instanceof BuildError)) throw e;
          notes.push(`the contrast of ${ASPECTS[c.aspect].words} on direction "${o.direction}" (${changeWords(c.aspect, o.changes)}) did not build: ${e.problems?.[0] ?? e.message}`);
          continue;
        }
        const home = fs.readFileSync(path.join(built.pub, 'index.html'), 'utf8');
        const base = made.find((m) => m.direction === o.direction && !Object.keys(m.changes).length);
        const cut = (h) => firstScreen(h, '').html;
        if (cut(home) === cut(base.home) || (c.aspect === 'imagery' && pictures(mainOf(cut(home))) === pictures(mainOf(cut(base.home))))) {
          notes.push(`the contrast of ${ASPECTS[c.aspect].words} on direction "${o.direction}" (${changeWords(c.aspect, o.changes)}) looks no different in a first screen, so it is not shown`);
          continue;
        }
        made.push({ direction: o.direction, changes: o.changes, contrast: c.aspect, built, home });
        done = true;
        break;
      }
      if (!done) notes.push(`no contrast of ${ASPECTS[c.aspect].words} is shown: none of its options built and looked different`);
    }

    // Ids follow the plan's order; letters and the order shown are mixed by the brief.
    made.forEach((m, i) => { m.id = `fs${i + 1}`; });
    const shownOrder = [...made].sort((a, b) => (order(brief.brief_id, a.id) < order(brief.brief_id, b.id) ? -1 : 1));
    shownOrder.forEach((m, i) => { m.label = `Sample ${LETTERS[i]}`; });

    const definition = {
      site: siteId, brief_id: brief.brief_id, company: brief.company?.name ?? siteId,
      people: plan.people,
      samples: shownOrder.map((m) => {
        const settings = { ...effectiveSettings(brief, brief.directions.find((d) => d.id === m.direction)).settings, ...m.changes };
        return { id: m.id, label: m.label, direction: m.direction, ...(m.contrast ? { contrast: m.contrast } : {}), changes: m.changes, describe: describe(settings), path: `/samples/${m.id}/` };
      }),
      // Each direction as the samples showed it: the outcome is applied only to a brief whose directions still stand so.
      bases: Object.fromEntries(brief.directions.map((d) => [d.id, directionDigest(brief, d)])),
    };

    fs.rmSync(out, { recursive: true, force: true });
    const write = (rel, data) => { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
    write(MARKER, 'Written by a build of a round of sample first screens, which empties this folder each time it builds.\n');
    write('round.json', `${JSON.stringify(definition, null, 2)}\n`);
    write('public/index.html', screenPage(definition.company));
    for (const f of ['screen.js', 'screen.css']) write(`public/_samples/${f}`, fs.readFileSync(path.join(here, 'screen', f)));
    const headers = [
      '# The screen: it runs its own script and asks only its own host.',
      ...['/', '/index.html', '/_samples/*'].flatMap((p) => [p, `  Content-Security-Policy: ${SCREEN_POLICY}`, '  X-Content-Type-Options: nosniff', '  Referrer-Policy: no-referrer', '  X-Robots-Tag: noindex, nofollow', '  Cache-Control: no-store']),
    ];
    const assets = new Map();
    const found = [];
    for (const m of shownOrder) {
      const pub = m.built.pub;
      const files = fs.readdirSync(pub, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(pub, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
      const kept = files.filter((f) => f.startsWith('assets/') && !SCRIPT_FILE.test(f));
      for (const f of kept) {
        const data = fs.readFileSync(path.join(pub, f));
        // Asset names carry their content's digest: one name is one file, in every sample.
        if (assets.has(f) && !assets.get(f).equals(data)) throw new BuildError(`Two samples ship different files as ${f}`);
        assets.set(f, data);
      }
      const has = (f) => kept.includes(f);
      const origin = new URL(m.built.pages[0].url).origin;
      const cut = firstScreen(m.home, m.label);
      write(`public/samples/${m.id}/index.html`, pageForDisk(cut.html, `samples/${m.id}/index.html`, has, origin));
      const own = fs.existsSync(path.join(pub, '_headers')) ? fs.readFileSync(path.join(pub, '_headers'), 'utf8') : '';
      headers.push('', `# ${m.label}: the site's own policy for its styles, shown in the screen's frames, running and sending nothing.`, `/samples/${m.id}/*`, `  Content-Security-Policy: ${samplePolicy(own)}`, '  X-Content-Type-Options: nosniff', '  Referrer-Policy: no-referrer', '  X-Robots-Tag: noindex, nofollow');
      found.push({ id: m.id, label: m.label, direction: m.direction, ...(m.contrast ? { contrast: m.contrast, changes: m.changes } : {}), sections: cut.sections, first_screen: m.built.manifest.theme.structure.first_screen, describe: definition.samples.find((s) => s.id === m.id).describe });
    }
    for (const [f, data] of assets) write(`public/${f}`, data);
    write('public/_headers', `${headers.join('\n')}\n`);
    const record = { site: siteId, brief_id: brief.brief_id, people: plan.people.map((p) => p.id), samples: found, notes };
    write('samples.json', `${JSON.stringify(record, null, 2)}\n`);
    if (!quiet) {
      console.log(`Built ${found.length} sample first screens of ${definition.company} for ${plan.people.length} ${plan.people.length === 1 ? 'person' : 'people'} -> ${path.relative(process.cwd(), out) || out}`);
      for (const f of found) console.log(`  ${f.label}: direction ${f.direction}${f.contrast ? `, with ${changeWords(f.contrast, f.changes)}` : ', as it stands'} (${f.describe})`);
      for (const note of notes) console.log(`  note: ${note}`);
    }
    return { out, definition, record };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
