// Drawings of the layout changes a round could make, one change at a time, for the review screen.
//
// A line that changes how a version is laid out (another first screen, other lists, another
// heading typeface, a part of the home page moved, left out or added) used to reach the person
// who decides as one sentence before Accept. Few people can picture "lists from cards to ruled
// columns" or "a first screen led by figures" from the words, and a wrong accept cost a round.
// So the round's build draws each such change the screen could ask of a version that can be
// chosen: the next version, as the next build would make it with that one change accepted, built
// by the same core and the same templates (core/build.js, core/theme/versions.js), from a copy
// of the brief with that change as the approval's next round. Its home page goes into the
// round's folder beside the version's own pages, and the round's definition lists it under the
// version (`previews`), named by the change it makes. The store hands the drawing to the line
// that asks for that change (src/lines.js, drawnOf), and the screen shows it beside the line.
//
// Every change the screen could ask is drawn, since nobody knows before the round which will be
// asked: each first screen and way of setting out lists the core draws, each heading typeface
// the screen offers, and each part of the home page moved one step, left out, or added under the
// first screen or lower down. Those a line would only record for a person (past the version's
// limit of structural changes, or on a point the brief locked) are not drawn. A drawing shows
// what the build does, also where that is not quite what was asked: content that cannot fill a
// first screen gets the version's own, and a proof section left out is placed again where the
// version's family puts proof. What it drew is kept beside it (`drew`), and the screen says so.
//
// A drawing's page is inert: it runs only the review's own small script, which marks the part
// that changed and scrolls to it, and its links lead nowhere from inside the screen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { ARRANGEMENT_VALUES, looksOf } from '../core/theme/structure.js';
import { ASPECTS, STRUCTURE_POINTS, partLabel, placeAdded, sayValue, structurePoints } from './src/vocab.js';
import { SECTION_ORDER, changeKey, moved } from './src/lines.js';

const HERO = '/taste/layout/hero';
const GRID = '/taste/layout/grid';
const FACE = '/taste/type/heading_class';
const ARRANGED = { first_screen: { setting: '/arrangement/first_screen', looks: HERO }, lists: { setting: '/arrangement/lists', looks: GRID } };
// The parts of a home page that are lists, in the order a drawing of other lists points at them.
const LIST_PARTS = ['offers', 'case_studies', 'insights', 'results', 'team'];
const FACES = Object.values(ASPECTS.typeface.ways).filter((w) => w.step).map((w) => w.step.to);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// What a drawing shows, in the words a line uses.
function says(c, op) {
  if (c.setting === ARRANGED.first_screen.setting) return `A first screen of ${sayValue(HERO, c.to)}`;
  if (c.setting === ARRANGED.lists.setting) return `Lists as ${sayValue(GRID, c.to)}`;
  if (c.setting === FACE) return `Headings in ${sayValue(FACE, c.to)}`;
  if (op.add) return `${partLabel(op.add)} added to the home page, ${op.where === 'high' ? 'under the first screen' : 'lower down'}`;
  if (op.drop) return `${partLabel(op.drop)} left out of the home page`;
  // One step up for one part is one step down for its neighbour: said the same way for both.
  const [upper, lower] = swapped(c.from, op);
  return `${partLabel(upper)} moved above ${partLabel(lower)} on the home page`;
}

// The two parts a move of one step swaps, the one that ends higher first.
function swapped(order, op) {
  const other = order[order.indexOf(op.move) + op.by];
  return op.by < 0 ? [op.move, other] : [other, op.move];
}

// Why the build would not make a change, in the screen's words where the build's are its own.
function plainly(why) {
  const required = /^The brief requires these home sections, and the build could not show them[^:]*: (.+)$/.exec(why);
  if (!required) return `The build stopped: ${why}`.slice(0, 300);
  const parts = required[1].split(/,\s*/).map(partLabel);
  const named = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return `The brief requires ${named} on the home page: the next drafts could not be built without ${parts.length > 1 ? 'them' : 'it'}.`.slice(0, 300);
}

// Every layout change the screen could ask of a version as one line the build makes, each once:
//   { setting, from, to, op, focus, slug }
// `def` is the version as the round defines it; `locked` the settings the brief locked.
export function layoutChanges(def, locked = new Set()) {
  const out = [];
  const seen = new Set();
  const order = def.section_order || [];
  const looks = { ...(def.looks || {}) };
  const settings = def.settings || {};
  const points = (lk, ord) => structurePoints(def.origin, lk, ord);
  const add = (c) => {
    const key = changeKey(c.setting, c.to);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };
  // Another first screen, or other lists: drawn by the core's fixed blocks, as a line makes them.
  for (const [key, a] of Object.entries(ARRANGED)) {
    const now = looks[key] ?? settings[a.looks];
    for (const look of ARRANGEMENT_VALUES[key]) {
      if (look === now) continue;
      // A look the brief locked against is a reopening, never built by a round.
      if (locked.has(a.looks) && look !== settings[a.looks]) continue;
      if (points({ ...looks, [key]: look }, order).length > STRUCTURE_POINTS) continue;
      add({ setting: a.setting, from: def.arrangement?.[key] ?? null, to: look, op: {}, focus: key === 'first_screen' ? 'hero' : null, slug: `${key === 'first_screen' ? 'first-screen' : 'lists'}-${look}` });
    }
  }
  // Another heading typeface, chosen by name.
  if (!locked.has(FACE)) {
    for (const face of FACES) if (face !== settings[FACE]) add({ setting: FACE, from: settings[FACE], to: face, op: {}, focus: 'hero', slug: `typeface-${face}` });
  }
  // The home page's parts: each moved one step, left out, or (one it can show) added. The first
  // screen is never left out or moved by a line, though the part under it may move above it.
  const slug = (to) => `order-${crypto.createHash('sha256').update(to.join(',')).digest('hex').slice(0, 12)}`;
  for (const part of order) {
    if (part === 'hero') continue;
    const left = order.filter((p) => p !== part);
    if (left.length >= 2) add({ setting: SECTION_ORDER, from: order, to: left, op: { drop: part }, focus: left[Math.min(order.indexOf(part), left.length - 1)], slug: slug(left) });
    for (const by of [-1, +1]) {
      const to = moved(order, part, by);
      // Both parts it swaps are marked in the drawing, the higher one first.
      if (!same(to, order)) add({ setting: SECTION_ORDER, from: order, to, op: { move: part, by }, focus: swapped(order, { move: part, by }).join(' '), slug: slug(to) });
    }
  }
  for (const part of def.addable || []) {
    for (const where of ['high', 'low']) {
      const to = placeAdded(order, part, where);
      if (points(looks, to).length > STRUCTURE_POINTS) continue;
      add({ setting: SECTION_ORDER, from: order, to, op: { add: part, where }, focus: part, slug: slug(to) });
    }
  }
  return out;
}

// The brief with one change as the approval's next round on the version: what the next build
// reads, had the decision-maker accepted that change alone.
export function briefWith(brief, def, n, change, asker) {
  const next = structuredClone(brief);
  const a = next.approval = { ...(next.approval || {}) };
  a.state = 'direction_chosen';
  a.chosen_direction = def.direction;
  delete a.approved_version;
  a.rounds = [...(a.rounds || []).filter((r) => r.n < n), { n, version: `${def.direction}-r${n}`, changes: [{ setting: change.setting, from: change.from, to: change.to, what: `Drawn for the review screen: ${says(change, change.op)}`, asked_by: asker }] }];
  if (next.status === 'ready') next.status = 'directions_shown';
  return next;
}

// The threads that draw: a few builds at once, each thread with a copy of the site's folder of
// its own, into which it writes each brief it is handed. One set for a round's build, whose
// versions all build from the same folder; close() ends them and removes the copies.
const WORKER = new URL('./preview-worker.js', import.meta.url);
export function openDrawer({ siteDir, work, threads } = {}) {
  const size = Math.max(1, threads ?? Math.min(4, os.availableParallelism?.() ?? os.cpus().length));
  const lanes = [];
  const queue = [];
  let seq = 0;
  const copy = (k) => {
    const site = path.join(work, `preview-site-${k}`);
    fs.rmSync(site, { recursive: true, force: true });
    fs.cpSync(siteDir, site, { recursive: true, filter: (src) => !/[\\/](?:node_modules|\.git|\.publisher-state)$/.test(src) });
    return site;
  };
  const start = (lane) => {
    const w = new Worker(WORKER);
    lane.worker = w;
    w.on('message', (m) => { const job = lane.job; if (job && m.id === job.id) { lane.job = null; job.resolve(m); pump(); } });
    // A thread that fails fails its build alone: that change is left undrawn, and says why.
    const fail = (why) => { const job = lane.job; lane.job = null; lane.worker = null; if (job) job.resolve({ id: job.id, ok: false, why }); pump(); };
    w.on('error', (e) => fail(`the drawing's build failed: ${String(e.message).slice(0, 200)}`));
    w.on('exit', (code) => { if (lane.worker === w) fail(`the drawing's build ended early (${code})`); });
  };
  const pump = () => {
    for (;;) {
      if (!queue.length) return;
      let lane = lanes.find((l) => !l.job && !l.closed);
      if (!lane && lanes.length < size) { lane = { site: copy(lanes.length), job: null, worker: null }; lanes.push(lane); }
      if (!lane) return;
      if (!lane.worker) start(lane);
      const job = queue.shift();
      lane.job = job;
      lane.worker.postMessage({ id: job.id, siteDir: lane.site, outDir: job.outDir, direction: job.direction, brief: job.brief });
    }
  };
  return {
    size,
    // One build: { outDir, direction, brief } -> { ok, pub, home, theme } or { ok: false, why }.
    draw: (job) => new Promise((resolve) => { queue.push({ ...job, id: ++seq, resolve }); pump(); }),
    async close() {
      for (const l of lanes) l.closed = true;
      await Promise.all(lanes.map((l) => l.worker?.terminate()));
      for (const l of lanes) fs.rmSync(l.site, { recursive: true, force: true });
    },
  };
}

// Draw every layout change of one version.
//   drawer    the threads that build (openDrawer), on the site's folder the round is built from
//   brief     the brief the round is built from
//   work      a folder of the build's own, for the drawings' builds
//   n         the round's number
//   def       the version, as the round defines it
//   kept      the files of the version's own build that go into the round's folder
//   locked    the settings the brief locked
//   partsOf   reads a page's parts, as the round lists them
//   keep      whether a file of a build goes into the round's folder
//   forDisk   a page as the round's folder serves it: (html, file, has) -> html
// Returns { previews, files, failed, styles }: the list for the round's definition, the files to
// write into the version's folder ([relative path, contents]), each change that would not build,
// and the hashes of the drawings' inline styles, for the version's policy.
// A change that would not build is in the list too, with why (`cannot`): accepted alone, it
// would stop the next build, and the screen says so beside its line.
export async function drawPreviews({ drawer, brief, work, n, def, kept, locked, partsOf, keep, forDisk }) {
  const asker = (brief.stakeholders || []).find((s) => s.is_decider)?.id ?? 'review';
  const changes = layoutChanges(def, locked);
  const jobs = changes.map((c, i) => ({ outDir: path.join(work, `preview-${def.id}-${i}`), direction: `${def.direction}-r${n}`, brief: `${JSON.stringify(briefWith(brief, def, n, c, asker), null, 2)}\n` }));
  const answers = await Promise.all(jobs.map((j) => drawer.draw(j)));
  const has = new Set(kept);
  const previews = [];
  const files = [];
  const failed = [];
  // A drawing's own inline style (another heading typeface is another style) is allowed by the
  // version's policy beside the version's own: both are the build's, from the same core.
  const styles = new Set();
  for (const [i, c] of changes.entries()) {
    const a = answers[i];
    if (!a.ok) {
      const why = String(a.why).replace(/\s+/g, ' ').trim().slice(0, 300);
      failed.push({ setting: c.setting, to: c.to, why });
      previews.push({ setting: c.setting, to: c.to, cannot: plainly(why) });
      fs.rmSync(jobs[i].outDir, { recursive: true, force: true });
      continue;
    }
    const own = fs.readdirSync(a.pub, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => path.relative(a.pub, path.join(e.parentPath, e.name)).split(path.sep).join('/')).filter(keep);
    // A picture, drawing or font the drawing needs and the version's own pages do not: copied beside them.
    for (const f of own) if (!has.has(f) && f.startsWith('assets/')) { has.add(f); files.push([f, fs.readFileSync(path.join(a.pub, f))]); }
    const html = fs.readFileSync(path.join(a.pub, a.home), 'utf8');
    const policy = fs.existsSync(path.join(a.pub, '_headers')) ? fs.readFileSync(path.join(a.pub, '_headers'), 'utf8') : '';
    const style = /^\s*Content-Security-Policy:.*?style-src ([^;]+)/m.exec(policy)?.[1] ?? '';
    for (const x of style.split(/\s+/)) if (/^'sha256-/.test(x)) styles.add(x);
    const parts = partsOf(html).filter((p) => p !== 'header' && p !== 'footer');
    const focus = c.focus ?? LIST_PARTS.find((p) => parts.includes(p)) ?? 'hero';
    // What it drew of the point the change is about: the look, the typeface, or the parts.
    const look = looksOf(a.theme.structure);
    const drew = c.setting === ARRANGED.first_screen.setting ? { first_screen: look.first_screen ?? null }
      : c.setting === ARRANGED.lists.setting ? { lists: look.lists ?? null }
        : c.setting === FACE ? { typeface: a.theme.settings[FACE] ?? null } : { parts };
    const file = `preview-${c.slug}.html`;
    const page = forDisk(html, a.home, (f) => has.has(f))
      .replace(/<html\b/, `<html data-preview-focus="${esc(focus)}" data-preview-says="${esc(`${def.name}, drawn with one change: ${says(c, c.op)}. Not chosen yet.`)}"`)
      .replace('</head>', '<script src="/_review/preview.js" defer></script>\n</head>');
    files.push([file, page]);
    previews.push({ setting: c.setting, to: c.to, path: `/v/${def.id}/${file}`, focus, drew });
    fs.rmSync(jobs[i].outDir, { recursive: true, force: true });
  }
  return { previews, files, failed, styles: [...styles] };
}
