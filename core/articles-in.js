// Articles that come from another system (Yomli) become article files of one site.
//
// Each handed-over article is cleaned and made into an ordinary article file by the adapter
// (foundation/inbound/yomli.js), and written into the site's own folder:
//
//   content/articles/<slug>.md   live: the next build has its page, feed entries and sitemap line
//   content/held/<slug>.md       held: in no build, until it is released
//
// From there the site is built and goes live the way every site does (bin/build.js, then the
// go-live module in publisher/). Nothing here builds a site to publish or sends anything.
//
// The rules it keeps:
//   - The same article twice is one page: the file is found by Yomli's id, whatever its title
//     says now, and updated in place, at the same address. Its first day stays its date.
//   - The same article by two routes is one page too: a copy that comes with another id (the
//     expert's feed and Yomli's own hand-over give one article two ids) but the same address,
//     once normalised (the article's url: foundation/inbound/yomli.js, canonicalLink), for the
//     same expert, by the other route, makes no page. The route that brought it first keeps the
//     page, and only its copies edit it; the other copy's answer is "same", and says which page,
//     which route and which id have it. So no two sources ever write over each other's words,
//     and an address that is one route's page stays that page. Within one route the ids decide,
//     as they always did: two items of one feed, or two of Yomli's articles, that name one
//     address (an author's page, say) stay two articles. One exception, for a feed that moves
//     and gives the same articles new ids: a feed's article under a new id takes the one page
//     of the feed with its address and its title or its words, at that page's address
//     (movedFeedPage below).
//   - A file that was changed on the site after Yomli's last import is the client's: it is kept,
//     and Yomli's newer version is not written over it.
//   - A site whose settings name no Yomli expert is not touched.
//   - A new article goes live on arrival unless the site's settings say it waits for the
//     client's yes (yomli.publish: after_approval); then it is held.
//   - A build to publish still stops on anything it stops on now (a fact that waits to be
//     confirmed, above all). So each live article is tried in a build to publish first, on a
//     copy of nothing: the site's own folder, built into a folder of the system's temporary
//     space. If the build stops with the article and did not without it, a new article is held,
//     with the build's reasons, and an update is not taken: the page stays as it was. The site
//     itself always still builds. Nothing that was held goes live without a build that went
//     through with it: when the site does not build as it stands, it stays held.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { buildSite } from './build.js';
import { parseFrontMatter, validate } from './foundation/load.js';
import { siteRoot, readInside, writeInside, listInside, pathInside, existsInside } from './foundation/files.js';
import { BuildError } from './foundation/util.js';
import { fromYomli, yomliSettings, articlesIn } from './foundation/inbound/yomli.js';

export const LIVE = 'content/articles';
export const HELD = 'content/held';
export const WAITS_FOR_YES = 'waits for the client\'s yes (site.json: yomli.publish is after_approval)';
const MOST = 100; // articles in one hand-over: a week's are a handful

const digest = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
const WRITTEN = /^ {2}written: .*$/m;
const unsigned = (text) => text.replace(WRITTEN, '  written: ""');
// An editor may save the file with Windows line ends or an unseen mark first: that is no change of words.
const plain = (text) => String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');

// The file's text, with a digest of itself in it, so that a later import can tell whether
// anyone changed the file since.
export function fileText(meta, body) {
  const front = YAML.stringify({ ...meta, yomli: { ...meta.yomli, written: '' } }, { lineWidth: 0 });
  const text = `---\n${front}---\n${body.trim()}\n`;
  return text.replace(WRITTEN, `  written: ${digest(text)}`);
}
export const changedOnSite = (raw) => { const text = plain(raw); const m = /^ {2}written: (\S+)$/m.exec(text); return !m || m[1] !== digest(unsigned(text)); };

// Every Markdown file under a folder of the site, at any depth.
function markdownIn(dir, where) {
  const walk = (rel) => listInside(dir, rel).flatMap((e) => (e.dir ? walk(e.rel) : e.name.endsWith('.md') ? [e.rel] : []));
  return walk(where);
}

// Every article file of the site that came from Yomli, live or held, by Yomli's id.
export function fromYomliOnSite(dir) {
  const out = new Map();
  for (const [where, held] of [[LIVE, false], [HELD, true]]) {
    for (const rel of markdownIn(dir, where)) {
      const text = readInside(dir, rel, 'utf8');
      let meta;
      try { ({ meta } = parseFrontMatter(text, rel)); } catch { continue; }
      if (!meta.yomli?.id) continue;
      const id = String(meta.yomli.id);
      if (out.has(id)) throw new BuildError(`${rel} and ${out.get(id).rel} are both Yomli's article ${id}; one article is one file. Keep one`);
      out.set(id, { id, rel, text, meta, held, slug: path.basename(rel, '.md') });
    }
  }
  return out;
}

function remove(dir, rel) { fs.rmSync(pathInside(dir, rel), { force: true }); }

// Does the site build to publish? Returns null, or the build's reasons. Whatever goes wrong in
// the build is a reason, never a crash: the files are put back as they were on any answer but null.
async function trial(dir, draft) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-website-trial-'));
  try {
    await buildSite({ siteDir: dir, outDir: out, draft, quiet: true });
    return null;
  } catch (e) {
    const problems = e instanceof BuildError && e.problems?.length ? e.problems : [String(e?.message || e)];
    return problems.length ? problems : ['the build stopped, and gave no reason'];
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}

const say = (problems) => problems.slice(0, 3).map((p) => p.replace(/\s+/g, ' ').slice(0, 400)).join('; ') + (problems.length > 3 ? `; and ${problems.length - 3} more` : '');

function siteState(dir) {
  let settings;
  try { settings = JSON.parse(readInside(dir, 'site.json', 'utf8')); } catch (e) { throw new BuildError(`site.json could not be read: ${e.message}`); }
  // The settings for Yomli are checked against the schema before anything is written.
  const shape = validate('site.schema.json', settings, 'site.json').filter((p) => p.startsWith('site.json/yomli'));
  if (shape.length) throw new BuildError(shape);
  const y = yomliSettings(settings);
  if (y.problems.length) throw new BuildError(y.problems);
  let brief;
  try { brief = JSON.parse(readInside(dir, 'brief.json', 'utf8')); } catch (e) { throw new BuildError(`brief.json could not be read: ${e.message}`); }
  const draft = settings.draft === true || !['ready', 'directions_shown', 'approved'].includes(brief.status);
  return { settings, y, draft };
}

// Which route brought a page or an article: the feed pickup marks its own; anything else is Yomli's.
const routeKey = (via) => (via === 'feed' ? 'feed' : 'yomli');
const routeOf = (via) => (routeKey(via) === 'feed' ? 'its expert\'s feed' : 'Yomli\'s own hand-over');
const linkKey = (account, link) => `${account}\n${link}`;

// The pages of the site by the article's own address: account and normalised address to the
// page. Where two pages name one address (two articles of one route), the first read stands for it.
export function byLinkOnSite(onSite) {
  const out = new Map();
  for (const had of onSite.values()) {
    if (!had.meta.yomli?.link) continue;
    const key = linkKey(String(had.meta.yomli.account), String(had.meta.yomli.link));
    if (!out.has(key)) out.set(key, had);
  }
  return out;
}

// Is this article another copy of one the site has under another id? The answer for its receipt, or null.
export function sameArticle(byLink, made, via) {
  const link = made.meta.yomli.link;
  if (!link) return null;
  const other = byLink.get(linkKey(made.account, link));
  if (!other || other.id === made.id || routeKey(other.meta.yomli.via) === routeKey(via)) return null;
  const why = `the same article (its address ${link}) is on the site already as ${other.rel}, brought by ${routeOf(other.meta.yomli.via)} with the id ${other.id}; one article makes one page, so this copy, by ${routeOf(via)}, was not taken. The page takes edits by the route that brought it`;
  return { id: made.id, state: 'same', slug: other.slug, file: other.rel, why, notes: made.notes };
}

// Words compared as a reader compares them: no capitals, accents, punctuation or spacing.
const folded = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const bodyOf = (had) => { try { return parseFrontMatter(had.text, had.rel).body; } catch { return null; } };

// A feed that moves (to a new platform, say) can give the same articles new ids. Within one
// route the ids decide, so such an article would make a second page. The page of the feed
// that is that article is found by its address and its title or its words: of the expert's
// pages that came by the feed, not under this id, not named by this hand-over and not written
// by it, the one page with the same address, once normalised, and the same title or the same
// words. One page only: where none or two match, the ids decide, as before, so items of one
// feed that share an address (a feed that links every item to the author's page) stay a page
// each. Yomli's own hand-over keeps its ids: this is for the feed's articles alone.
export function movedFeedPage(onSite, made, via, { named = new Set(), written = new Set() } = {}) {
  const link = made.meta.yomli.link;
  if (routeKey(via) !== 'feed' || !link || onSite.has(made.id)) return null;
  const title = folded(made.meta.title);
  const words = folded(made.body);
  const matches = [...onSite.values()].filter((p) => p.id !== made.id && !named.has(p.id) && !written.has(p.id)
    && routeKey(p.meta.yomli?.via) === 'feed' && String(p.meta.yomli?.account) === made.account && p.meta.yomli?.link === link
    && ((title && folded(p.meta.title) === title) || (words && folded(bodyOf(p)) === words)));
  return matches.length === 1 ? matches[0] : null;
}

// Takes the articles of one hand-over. `data` is the parsed file: one article, a list, or
// { articles: [...] }. Returns one result for each article, in order:
//   { id, state, slug, file, why, notes }   state: live | held | updated | unchanged | kept | refused | same
//   same: another copy of an article the site has under another id (see the rules above)
// An article is held for one of two things, written in its file (yomli.held_for):
//   yes     the client's yes (after_approval): only `release` takes it live;
//   build   the site would not build to publish with it, or it could not be tried: the next
//           import that can try it takes it live if the build then goes through.
export async function importArticles({ siteDir, data, tryBuild = true }) {
  const dir = siteRoot(siteDir);
  const list = articlesIn(data);
  if (!list) throw new BuildError('The hand-over holds no article: give one article, a list of them, or { "articles": [...] }');
  if (list.length > MOST) throw new BuildError(`The hand-over holds ${list.length} articles; one takes at most ${MOST}. Split it`);
  const { settings, y, draft } = siteState(dir);
  const results = [];
  if (!y.experts.length) {
    for (const a of list) results.push({ id: a?.id == null ? null : String(a.id), state: 'refused', why: 'this site takes no Yomli article: its settings name no Yomli expert (site.json, "yomli")', notes: [] });
    return { results, notes: ['nothing was written: the site is as it was'] };
  }
  const notes = [];
  const kind = draft ? 'as a draft' : 'to publish';
  const onSite = fromYomliOnSite(dir);
  const byLink = byLinkOnSite(onSite);
  const taken = new Set([...markdownIn(dir, LIVE), ...markdownIn(dir, HELD)].map((rel) => path.basename(rel, '.md')));
  // Whether the site builds as it stands. If it does not, no article can be tried, and none is blamed.
  const before = tryBuild ? await trial(dir, draft) : null;
  if (before) notes.push(`the site does not build ${kind} as it stands, so no article could be tried in a build: ${say(before)}`);
  const untried = !tryBuild ? 'the import was told not to try it in a build' : before ? `the site does not build ${kind} as it stands, so it could not be tried` : null;
  const seen = new Set();
  // The ids this hand-over names, and the pages it has written: neither is taken over by a moved feed's article.
  const named = new Set(list.map((a) => (a && typeof a === 'object' && a.id != null ? String(a.id).trim() : null)).filter(Boolean));
  const written = new Set();

  for (const raw of list) {
    const made = fromYomli(raw, settings);
    if (!made.ok) { results.push({ id: raw?.id == null ? null : String(raw.id), state: 'refused', why: made.why, notes: [] }); continue; }
    const { id } = made;
    if (seen.has(id)) { results.push({ id, state: 'refused', why: 'the same id came twice in this hand-over; the first was taken', notes: [] }); continue; }
    seen.add(id);
    written.add(id);
    // A moved feed's article under a new id is the page the feed brought before: it takes that page, at its address.
    const moved = movedFeedPage(onSite, made, raw.via, { named, written });
    const had = onSite.get(id) ?? moved;
    if (moved) {
      written.add(moved.id);
      made.notes = [...made.notes, `the feed gives this article a new id; it was ${moved.id}, and its page ${moved.rel} stays at its address under the new one`];
    }
    // Once the page is written under the new id, the old id no longer names it.
    const settle = () => {
      if (!moved) return;
      onSite.delete(moved.id);
      const key = linkKey(made.account, moved.meta.yomli.link);
      if (byLink.get(key)?.id === moved.id) byLink.set(key, onSite.get(id));
    };
    // Checked for an article the site has by its id too: an edit that now names another route's page is not written.
    const same = sameArticle(byLink, made, raw.via);
    if (same) { results.push(same); continue; }
    if (had && changedOnSite(had.text)) {
      results.push({ id, state: 'kept', slug: had.slug, file: had.rel, why: `${had.rel} was changed on the site after Yomli's last import, so the site's own words are kept and Yomli's newer version was not written over it`, notes: made.notes });
      continue;
    }
    let slug = had?.slug;
    if (!slug) { slug = made.slug; for (let n = 2; taken.has(slug); n++) slug = `${made.slug}-${n}`; }
    taken.add(slug);
    const meta = { ...made.meta };
    if (had?.meta.date) meta.date = String(had.meta.date); // the day it first went up stays its date
    if (meta.updated < meta.date) meta.updated = meta.date;
    const heldText = (heldFor, why) => fileText({ ...meta, yomli: { ...meta.yomli, held_for: heldFor, held_because: why.slice(0, 1500) } }, made.body);
    const heldRel = had?.held ? had.rel : `${HELD}/${slug}.md`;
    const liveRel = had && !had.held ? had.rel : `${LIVE}/${slug}.md`;
    const put = (rel, text, state, why, held) => {
      if (had && had.rel === rel && unsigned(plain(had.text)) === unsigned(text)) { results.push({ id, state: 'unchanged', slug, file: rel, why, notes: made.notes }); return; }
      writeInside(dir, rel, text);
      if (had && had.rel !== rel) remove(dir, had.rel);
      onSite.set(id, { id, rel, text, meta, held, slug });
      settle();
      if (meta.yomli.link && !byLink.has(linkKey(made.account, meta.yomli.link))) byLink.set(linkKey(made.account, meta.yomli.link), onSite.get(id));
      results.push({ id, state, slug, file: rel, why, notes: made.notes });
    };

    // Held for the client's yes: it stays held, updated, until it is released.
    const waitsForYes = had ? had.held && (had.meta.yomli?.held_for === 'yes' || made.publish === 'after_approval') : made.publish === 'after_approval';
    if (waitsForYes) { put(heldRel, heldText('yes', WAITS_FOR_YES), 'held', WAITS_FOR_YES, true); continue; }

    const text = fileText(meta, made.body);
    if (untried) {
      // Nothing goes live untried that was held, or, when the site itself does not build, that is new.
      if (had?.held || (!had && tryBuild)) { const why = `it stays held: ${untried}`; put(heldRel, heldText('build', why), 'held', why, true); continue; }
      put(liveRel, text, had ? 'updated' : 'live', had ? `${untried}; the page was live already` : untried, false);
      continue;
    }
    if (had && had.rel === liveRel && unsigned(plain(had.text)) === unsigned(text)) { results.push({ id, state: 'unchanged', slug, file: liveRel, notes: made.notes }); continue; }
    // Tried in a build with the new text in place; the old file stays until the build went through.
    writeInside(dir, liveRel, text);
    const stops = await trial(dir, draft);
    if (!stops) {
      if (had && had.rel !== liveRel) remove(dir, had.rel);
      onSite.set(id, { id, rel: liveRel, text, meta, held: false, slug });
      settle();
      if (meta.yomli.link && !byLink.has(linkKey(made.account, meta.yomli.link))) byLink.set(linkKey(made.account, meta.yomli.link), onSite.get(id));
      results.push({ id, state: had && !had.held ? 'updated' : 'live', slug, file: liveRel, notes: made.notes });
      continue;
    }
    // The build stops with this article, and did not without it.
    if (had && !had.held) {
      writeInside(dir, had.rel, had.text);
      results.push({ id, state: 'kept', slug, file: had.rel, why: `Yomli's newer version was not taken, since the site would not build ${kind} with it: ${say(stops)}. The page stays as it was`, notes: made.notes });
      continue;
    }
    remove(dir, liveRel);
    const why = `the site would not build ${kind} with it: ${say(stops)}`;
    put(heldRel, heldText('build', why), 'held', why, true);
  }
  return { results, notes };
}

// The client's yes: a held article goes live, tried first like one that arrives. It goes live
// only after a build that goes through, unless the call says not to try it.
export async function releaseArticle({ siteDir, id, tryBuild = true }) {
  const dir = siteRoot(siteDir);
  const had = fromYomliOnSite(dir).get(String(id));
  if (!had) throw new BuildError(`The site has no article from Yomli with the id ${id}`);
  if (!had.held) return { id: had.id, state: 'unchanged', slug: had.slug, file: had.rel, why: 'it is live already' };
  const { draft } = siteState(dir);
  const kind = draft ? 'as a draft' : 'to publish';
  const rel = `${LIVE}/${had.slug}.md`;
  if (existsInside(dir, rel)) throw new BuildError(`${rel} is there already, and is another article; rename one of the two`);
  if (tryBuild) {
    const before = await trial(dir, draft);
    if (before) return { id: had.id, state: 'held', slug: had.slug, file: had.rel, why: `it stays held: the site does not build ${kind} as it stands, so it could not be tried: ${say(before)}` };
  }
  // The note that said why it waits goes with the yes. A file the client changed keeps their words, as it is.
  const edited = changedOnSite(had.text);
  const { meta, body } = parseFrontMatter(had.text, had.rel);
  const yomli = { ...meta.yomli };
  delete yomli.held_because; delete yomli.held_for; delete yomli.written;
  const text = edited ? had.text.replace(/^ {2}held_because: .*\r?\n/m, '').replace(/^ {2}held_for: .*\r?\n/m, '') : fileText({ ...meta, yomli }, body);
  writeInside(dir, rel, text);
  const stops = tryBuild ? await trial(dir, draft) : null;
  if (stops) {
    remove(dir, rel);
    return { id: had.id, state: 'held', slug: had.slug, file: had.rel, why: `it stays held: the site would not build ${kind} with it: ${say(stops)}` };
  }
  remove(dir, had.rel);
  return { id: had.id, state: 'live', slug: had.slug, file: rel };
}
