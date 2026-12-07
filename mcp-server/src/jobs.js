// What the work process does: the jobs the server hands it (see work.js for
// the server's side, work-process.js for how one job is started and ended).
//
// This is the only module that loads the Markdown library (text.js, edits.js)
// and the generator (../../core). The server's own process loads neither.
//
// A job opens the site's store to read, and writes only inside the folder it
// was given. Nothing here makes a version or stores a file's content: the
// server does that, afterwards, with an answer that says the change is good.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { imageSize } from 'image-size';
import { InputError, plainText, markdownImages, setTextLimits } from './text.js';
import { readSite, mustFindPage, mustFindPost, libraryImages, sameImage } from './content.js';
import { postAuthor, signing } from './signing.js';
import { editPage, savePost, updateSettings, swapImage } from './edits.js';
import { SiteStore, StoreError, treeHash, isStorePath } from './store.js';
import { plainProblems } from './build.js';
import { LIMITS } from './limits.js';

// The generator is loaded when the first build needs it: a job that only reads,
// or that is refused at the door, ends without it.
const generator = () => import('../../core/index.js');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const megabytes = (bytes) => (bytes / (1024 * 1024)).toFixed(1);
// The stack or a single value came to its end: work-process.js answers that in plain words.
const ranOut = (e) => e instanceof RangeError && /call stack|Invalid (string|array) length/i.test(e.message);

// ---- building ---------------------------------------------------------------

// The pages and feeds of a build, in bytes: every text file a visitor's browser
// or a feed reader is sent. Pictures are not counted.
function textBytes(dir) {
  let n = 0;
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile() && /\.(html|xml|json|txt)$/.test(f.name)) n += fs.statSync(path.join(f.parentPath ?? f.path, f.name)).size;
  return n;
}

// Builds a tree that is not a version yet, in a folder under `under` that is
// removed again. `fresh` holds the contents the store does not have yet, by
// their hash. Returns { ok, problems, warnings, pages, bytes }: bytes is the
// size of the pages and feeds it built.
export async function tryBuild(store, tree, { fresh, under = os.tmpdir() } = {}) {
  const dir = fs.mkdtempSync(path.join(under, 'site-try-'));
  const siteDir = path.join(dir, 'site');
  const outDir = path.join(dir, 'out');
  const { buildSite, BuildError } = await generator();
  try {
    store.materializeTree(tree, siteDir, fresh);
    const { manifest, pub } = await buildSite({ siteDir, outDir, quiet: true });
    return { ok: true, problems: [], warnings: manifest.warnings || [], pages: manifest.pages.map((p) => ({ path: p.path, kind: p.kind, sha: p.sha })), bytes: textBytes(pub), firstScreen: manifest.theme?.structure?.first_screen ?? null };
  } catch (e) {
    if (e instanceof BuildError) return { ok: false, problems: plainProblems(e.problems, siteDir) };
    // Running out of stack is not "this does not build": it is said as what it is.
    if (ranOut(e)) throw e;
    // Anything else the generator throws on odd input is still "this does not build".
    return { ok: false, problems: plainProblems([`The generator could not build this: ${e.message}`], siteDir) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Builds a version for keeping: the folder holds site/ and out/, and out/ holds
// public/, worker/ and build.json. The caller owns the folder and removes it.
// The photos' smaller copies that a preview kept go in beside the version's
// files (store.js, photoCopiesOf): a build that goes live has them.
export async function buildVersion(store, n, { into } = {}) {
  const dir = into || fs.mkdtempSync(path.join(os.tmpdir(), 'site-build-'));
  const siteDir = path.join(dir, 'site');
  const outDir = path.join(dir, 'out');
  const { buildSite, BuildError } = await generator();
  store.materialize(n, siteDir);
  store.addPhotoCopies?.(n, siteDir);
  try {
    const { manifest } = await buildSite({ siteDir, outDir, quiet: true });
    return { ok: true, dir, outDir, manifest };
  } catch (e) {
    if (!into) fs.rmSync(dir, { recursive: true, force: true });
    if (ranOut(e)) throw e;
    return { ok: false, problems: plainProblems(e instanceof BuildError ? e.problems : [e.message], siteDir) };
  }
}

// ---- reads that need the Markdown library -----------------------------------

function usesOf(site, image) {
  const on = [];
  const docs = [{ doc: site.home, name: '/' }, ...site.pages.map((p) => ({ doc: p, name: p.path })), ...site.posts.map((p) => ({ doc: p, name: p.path }))];
  for (const { doc, name } of docs) {
    const inText = markdownImages(doc.body).filter((i) => sameImage(i.rel, image));
    if (inText.length) on.push({ on: name, where: 'in the text', description: inText[0].alt });
    if (sameImage(doc.meta.sections?.hero?.image?.src, image)) on.push({ on: name, where: 'the main picture of the opening section (shown only if the design has a picture there)', description: doc.meta.sections.hero.image.alt });
    if (doc.meta.image && sameImage(doc.meta.image, image)) on.push({ on: name, where: 'the picture shown when the post is shared', description: doc.meta.image_alt });
  }
  for (const p of site.settings.people || []) if (p.image && sameImage(p.image, image)) on.push({ on: 'the team list', where: p.name });
  return on;
}

const imagesIn = (site, md) => markdownImages(md).map((i) => ({ image: libraryImages(site).find((l) => sameImage(l.name, i.rel))?.name || i.rel, description: i.alt }));
const faqOut = (list) => (list || []).map((f) => ({ question: f.q, answer: f.a }));

function getPage(store, n, args) {
  const site = readSite(store, n);
  const found = mustFindPage(site, args.path);
  if (found.kind === 'home') {
    const m = site.home.meta;
    return {
      path: '/', title: m.title, description: m.description, updated: String(m.updated),
      sections: m.sections,
      how_to_change: 'Use edit_page with path "/". "headline", "lead" and "eyebrow" change the opening section (the big headline is sections.hero.headline). Other sections: sections: { "<name>": { "<field>": value } } with the names and fields shown here. Words between *stars* are shown with emphasis. The main picture is sections.hero.image: a new photo goes in with swap_image and page "/" (no "current" needed), one from the library with sections: { "hero": { "image": { "src": "<library name>", "alt": "<what it shows>" } } }, and sections: { "hero": { "image": null } } takes it out.',
    };
  }
  const p = found.doc, m = p.meta;
  const shown = ['template', 'path', 'title', 'description', 'headline', 'lead', 'eyebrow', 'updated', 'lead_offers', 'faq'];
  return {
    path: p.path, template: m.template, title: m.title, description: m.description,
    headline: m.headline ?? null, lead: m.lead ?? null, eyebrow: m.eyebrow ?? null, updated: String(m.updated),
    form: m.lead_offers ? [].concat(m.lead_offers)[0] : null,
    faq: faqOut(m.faq),
    body: p.body.trim(),
    images: imagesIn(site, p.body),
    other_fields_read_only: Object.fromEntries(Object.entries(m).filter(([k]) => !shown.includes(k))),
  };
}

function getPost(store, n, args) {
  const site = readSite(store, n);
  const p = mustFindPost(site, args.slug), m = p.meta;
  return {
    slug: p.slug, address: p.path, title: m.title, description: m.description, published: String(m.date), updated: String(m.updated),
    topics: m.topics, author: postAuthor(site, p), reviewer: m.reviewer ?? null, form_offer: m.lead_offer ?? null,
    in_short: m.in_short ?? null, faq: faqOut(m.faq), image: m.image ?? null, image_description: m.image_alt ?? null,
    body: p.body.trim(), images: imagesIn(site, p.body),
  };
}

function listImages(store, n) {
  const site = readSite(store, n);
  const org = site.settings.organization;
  const design = [org.logo, org.logo_on_dark, ...Object.values(site.settings.icons || {}), site.settings.social_image?.src].filter(Boolean);
  return {
    images: libraryImages(site).map((img) => {
      const file = img.files.includes(img.name) ? img.name : img.files.at(-1);
      let size = {};
      try { const d = imageSize(store.read(n, `assets/${file}`)); size = { width: Math.round(d.width), height: Math.round(d.height) }; } catch { /* a file whose size cannot be read is listed without one */ }
      const used = usesOf(site, img.name);
      const belongs = design.some((d) => sameImage(d, img.name)) || (img.name.startsWith('social/') && !used.length);
      return { image: img.name, ...size, description: site.library[img.name]?.description || used.find((u) => u.description)?.description || null, used_on: used.map((u) => `${u.on} (${u.where})`), ...(belongs ? { part_of_the_design: true } : {}), ...(site.library[img.name]?.from ? { came_from: site.library[img.name].from } : {}) };
    }),
    how_to_use: 'In a page\'s or post\'s Markdown, show a picture as ![what it shows](image-name), with the name from this list. swap_image replaces a picture or adds a new one from a web address. Pictures marked part_of_the_design cannot be swapped here.',
  };
}

// ---- a change to the draft ----------------------------------------------------

const MAKE = {
  edit_page: (site, job, more) => editPage(site, job.args, more),
  save_post: (site, job, more) => savePost(site, job.args, more),
  update_settings: (site, job) => updateSettings(site, job.args),
  swap_image: (site, job, more, dir) => swapImage(site, job.args, { ...more, fetched: job.fetched ? { ...job.fetched, bytes: fs.readFileSync(path.join(dir, 'fetched')) } : null }),
};

// The whole of a change but its last step: reads the words that were sent,
// makes the files the change comes to, builds the site with them and measures
// what was built. The new files are left in <dir>/changes for the server, with
// the hash of the tree they make; the server stores them only if this says ok.
async function change(store, job, dir) {
  const make = MAKE[job.tool];
  if (!make) throw new Error(`no such change: ${job.tool}`);
  const base = job.base;
  const site = readSite(store, base);
  const reason = job.args.note != null ? plainText(job.args.note, 'note', { max: 300 }) : undefined;
  const { changes, summary, result, expect } = await make(site, job, { today: job.today, by: job.by }, dir);
  const tree = { ...store.tree(base) };
  const fresh = new Map();
  const files = [];
  fs.mkdirSync(path.join(dir, 'changes'), { recursive: true });
  for (const [i, c] of (changes || []).entries()) {
    if (!isStorePath(c.path)) throw new StoreError('bad_path', `"${c.path}" is not a place a site keeps a file`);
    if (c.remove) { delete tree[c.path]; files.push({ path: c.path, remove: true }); continue; }
    const buf = Buffer.isBuffer(c.data) ? c.data : Buffer.from(String(c.data), 'utf8');
    const hash = sha256(buf);
    tree[c.path] = hash;
    fresh.set(hash, buf);
    fs.writeFileSync(path.join(dir, 'changes', String(i)), buf);
    files.push({ path: c.path, file: String(i), bytes: buf.length });
  }
  if (treeHash(tree) === store.version(base).tree_hash) throw new InputError('The site already says exactly that; nothing was changed.');
  const built = await tryBuild(store, tree, { fresh, under: dir });
  if (!built.ok) throw new InputError(`Nothing was saved, because the site would not build with this change:\n- ${built.problems.join('\n- ')}`);
  const most = job.limits?.builtBytes ?? LIMITS['built-size'].is;
  // A site already over the limit (the limit was lowered, or the site was
  // stored before it) may still be made smaller, or kept the same size: the
  // version it changes is built as well, only then, to know its size.
  if (built.bytes > most && !(await noLarger(store, base, built.bytes, dir))) throw new InputError(`Nothing was saved, because the site's pages and feeds would then take ${megabytes(built.bytes)} MB, and a site may take ${megabytes(most)} MB at most. Shorten the text, or take a page or a post away first. If the site has simply grown, the studio can raise this limit.`);
  if (expect?.homePicture != null) Object.assign(result, homePictureShown(built.firstScreen, expect.homePicture));
  return { ok: true, summary, result, ...(reason ? { reason } : {}), changes: files, tree_hash: treeHash(tree) };
}

// The home page's main picture, against the first screen the design drew with it (core/blocks/hero.js).
// Three first screens have a place for a picture; the others open with something else, and a
// picture put there would not be seen, so it is refused rather than kept out of sight.
const PICTURED = { split: 'beside the headline', stacked: 'under the headline, at full width', 'statement-drawing': 'beside the headline' };
const INSTEAD = {
  panel: 'its key figures in a panel beside the headline', band: 'its key figures in a row under the headline',
  front: 'its newest articles', side: 'its newest article beside the headline',
  result: 'a client\'s results', quote: 'a client\'s own words', names: 'the names that vouch for the business',
  statement: 'the headline alone',
  row: 'its newest articles side by side under the headline', 'quote-wide': 'a client\'s own words, wide under the headline',
  'names-wide': 'the names that vouch for the business, in a row under the headline',
};
export function homePictureShown(firstScreen, placed) {
  // A build that names no first screen (an older design, or a home page that drew none) cannot
  // say whether a picture would be seen: it is refused as that, not as a screen with no place.
  if (firstScreen == null) {
    if (placed) throw new InputError('Nothing was saved: the built site does not say which first screen its design draws on the home page, so it cannot be known that the picture would be seen there. This is the studio\'s to look at, not this connection\'s. A photo can still go in a page\'s text: swap_image without "current" adds it to the library, then write ![what it shows](its name) in the page\'s body with edit_page.');
    return { shown: 'No picture now.' };
  }
  if (placed) {
    if (PICTURED[firstScreen]) return { shown: `On the home page's first screen, ${PICTURED[firstScreen]}.` };
    throw new InputError(`Nothing was saved: this site's design opens the home page with ${INSTEAD[firstScreen] || 'something other than a picture'}, and has no place there for a picture, so it would not be seen. The design is the studio's to change, not this connection's. A photo can still go in a page's text: swap_image without "current" adds it to the library, then write ![what it shows](its name) in the page's body with edit_page.`);
  }
  return { shown: ['split', 'stacked'].includes(firstScreen) ? 'No picture now: the design shows a plain coloured panel in its place until another is put in.' : `No picture now: the home page opens with ${INSTEAD[firstScreen] || 'its words'}.` };
}

async function noLarger(store, base, bytes, dir) {
  const before = await tryBuild(store, { ...store.tree(base) }, { fresh: new Map(), under: dir });
  return before.ok && bytes <= before.bytes;
}

// ---- a hand-over from Yomli ---------------------------------------------------

// The Yomli inbox's steps 2 and 4 (../../inbox/src/local.js), here, with this
// process's limits: the articles written into the site as version `base` has
// it, each tried in a build first, or held; then, where an article went live
// or an earlier send was left unended (pendingBefore), the site built to
// publish into <dir>/out. The changed files are left in <dir>/changes, as a
// change to the draft leaves them; the server makes the version (inbox.js).
// A fault no retry mends comes back as { lasting }, in words that name no
// folder of this machine.
async function inbox(store, job, dir) {
  const { writeAndBuild, Lasting, WENT_LIVE } = await import('../../inbox/src/local.js');
  const siteDir = path.join(dir, 'site');
  const outDir = path.join(dir, 'out');
  const base = job.base;
  store.materialize(base, siteDir);
  // The photos' smaller copies that a preview kept: the build that goes live
  // with no check has them as the client's last publish did. They are not
  // the articles' change, and stay out of the inbox's version.
  const copies = new Map(store.addPhotoCopies(base, siteDir).map((c) => [c.path, c.sha]));
  const said = (s) => String(s).split(siteDir).join('the site').split(dir).join('a folder');
  const { kind, data, ids, pendingBefore } = job.inbox;
  let done;
  try {
    done = await writeAndBuild({ siteDir, outDir, kind, data, ids, build: (list) => Boolean(pendingBefore) || list.some((a) => WENT_LIVE.has(a.state)) });
  } catch (e) {
    if (e instanceof Lasting) return { ok: true, lasting: said(e.message) };
    throw e;
  }
  // What the articles changed, against the version they were written into:
  // every file that a build reads, as materialize wrote them.
  const before = store.tree(base);
  const reads = /^(brief\.json|site\.json|content\/|assets\/)/;
  const now = new Map();
  for (const f of fs.readdirSync(siteDir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const rel = path.relative(siteDir, path.join(f.parentPath ?? f.path, f.name)).split(path.sep).join('/');
    now.set(rel, fs.readFileSync(path.join(siteDir, rel)));
  }
  const changes = [];
  fs.mkdirSync(path.join(dir, 'changes'), { recursive: true });
  for (const [rel, buf] of now) {
    const hash = sha256(buf);
    if (before[rel] === hash || copies.get(rel) === hash) continue;
    if (!isStorePath(rel)) return { ok: true, lasting: `the article would be written to ${said(rel)}, which is not a place a site keeps a file` };
    const file = String(changes.length);
    fs.writeFileSync(path.join(dir, 'changes', file), buf);
    changes.push({ path: rel, file, sha: hash });
  }
  for (const rel of Object.keys(before)) if (reads.test(rel) && !now.has(rel)) changes.push({ path: rel, remove: true });
  return {
    ok: true,
    articles: done.articles.map((a) => ({ id: String(a.id), state: a.state, ...(a.slug ? { slug: a.slug } : {}), ...(a.why ? { why: said(a.why) } : {}) })),
    notes: (done.notes || []).map(said),
    changes,
    built: done.built ? { draft: done.built.draft } : null,
    buildError: done.buildError ? said(done.buildError) : null,
  };
}

// ---- one job ------------------------------------------------------------------

export async function runJob(job, dir) {
  setTextLimits(job.limits);
  const store = job.store ? new SiteStore(job.store) : null;
  switch (job.kind) {
    case 'change': return change(store, job, dir);
    case 'page': return { ok: true, data: getPage(store, job.base, job.args) };
    case 'post': return { ok: true, data: getPost(store, job.base, job.args) };
    case 'images': return { ok: true, data: listImages(store, job.base) };
    case 'signing': return { ok: true, data: signing(readSite(store, job.base)) };
    // The few words of a note, where no change is made with them (undo).
    case 'note': return { ok: true, reason: plainText(job.note, 'note', { max: 300 }) };
    case 'inbox': return inbox(store, job, dir);
    // A version built for keeping, in this job's own folder (the build-only check).
    case 'build': {
      const b = await buildVersion(store, job.version, { into: dir });
      return b.ok ? { ok: true, built: true, pages: b.manifest.pages.length } : { ok: true, built: false, problems: b.problems };
    }
    default: throw new Error(`no such job: ${job.kind}`);
  }
}
