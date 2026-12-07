// A site's content, read out of one version of the store and written back as
// whole files. Front matter is always written by the YAML library from plain
// values, never glued together from text, so a value can never spill into
// another key or out of its quotes.
import YAML from 'yaml';
import { InputError } from './input-error.js';

export const HOME = 'content/home.md';
export const SETTINGS = 'site.json';
export const LIBRARY = 'library.json';
export const pageFile = (slug) => `content/pages/${slug}.md`;
export const postFile = (slug) => `content/articles/${slug}.md`;
export const archivedPageFile = (slug) => `archive/pages/${slug}.md`;
export const archivedPostFile = (slug) => `archive/articles/${slug}.md`;

export function parseDoc(text, file = 'the file') {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file} has no front matter`);
  return { meta: YAML.parse(m[1]) || {}, body: m[2] };
}

export function composeDoc(meta, body = '') {
  const clean = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined && v !== null));
  const yaml = YAML.stringify(clean, { lineWidth: 0 }).trimEnd();
  // The closing line of the front matter is the first "---" on a line of its
  // own. A YAML value can never produce one (the library quotes it), and a
  // body is only ever text after that line.
  const text = String(body || '').replace(/^\n+/, '').trimEnd();
  return `---\n${yaml}\n---\n${text ? `${text}\n` : ''}`;
}

// The calendar day it is now, where the business is.
export function todayIn(timezone = 'UTC', now = new Date()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); } catch { return now.toISOString().slice(0, 10); }
}

const json = (text, what) => { try { return JSON.parse(text); } catch { throw new Error(`${what} is not valid JSON`); } };

// Everything a tool needs to know about one version, read once.
export function readSite(store, n) {
  const settings = json(store.readText(n, SETTINGS), SETTINGS);
  const brief = json(store.readText(n, 'brief.json'), 'brief.json');
  const libraryText = store.readText(n, LIBRARY);
  const library = libraryText ? json(libraryText, LIBRARY) : {};
  const doc = (file) => ({ file, ...parseDoc(store.readText(n, file), file) });
  const slugOf = (file) => file.replace(/^.*\//, '').replace(/\.md$/, '');
  // A page's name is its file's place under its folder, so a page in a folder
  // of its own (content/pages/case-studies/<name>.md) keeps that folder when
  // it is removed and brought back, and two pages of one name in two folders
  // stay two.
  const pageSlugOf = (file) => file.replace(/^(content|archive)\/pages\//, '').replace(/\.md$/, '');
  const home = doc(HOME);
  const pages = store.list(n, 'content/pages/').map((f) => ({ slug: pageSlugOf(f), ...doc(f) })).map((p) => ({ ...p, path: normalPath(p.meta.path) }));
  const articlesPath = settings.articles.path;
  const posts = store.list(n, 'content/articles/').map((f) => ({ slug: slugOf(f), ...doc(f) })).map((p) => ({ ...p, path: `${articlesPath}${p.slug}/` }))
    .sort((a, b) => String(b.meta.date).localeCompare(String(a.meta.date)) || a.slug.localeCompare(b.slug));
  const archivedPages = store.list(n, 'archive/pages/').map((f) => ({ slug: pageSlugOf(f), ...doc(f) }));
  const archivedPosts = store.list(n, 'archive/articles/').map((f) => ({ slug: slugOf(f), ...doc(f) }));
  const assets = store.list(n, 'assets/').map((f) => f.slice('assets/'.length));
  const site = { version: n, settings, brief, library, home, pages, posts, archivedPages, archivedPosts, assets, articlesPath };
  // A picture's own bytes, for a check that the library's record cannot answer (edits.js,
  // knownWidth). Not enumerable: a site is otherwise plain data.
  Object.defineProperty(site, 'readAsset', { value: (file) => store.read(n, `assets/${file}`) });
  return site;
}

export function normalPath(p) {
  return `/${String(p || '').trim()}/`.replace(/\/+/g, '/');
}

// Finds what an assistant means by a page: its address, with or without slashes.
export function findPage(site, ref) {
  const want = normalPath(ref);
  if (want === '/') return { kind: 'home', doc: site.home, path: '/' };
  const page = site.pages.find((p) => p.path === want);
  if (page) return { kind: 'page', doc: page, path: page.path };
  return null;
}

// Slashes taken off both ends, in one pass. (The pattern /^\/+|\/+$/g did
// the same in a time that grows with the square of a run of slashes inside
// the text: a post address of 100,000 slashes took four seconds.)
export function trimSlashes(s) {
  let from = 0, to = s.length;
  while (from < to && s[from] === '/') from += 1;
  while (to > from && s[to - 1] === '/') to -= 1;
  return s.slice(from, to);
}

// Finds a post by its slug or by its address.
export function findPost(site, ref) {
  let s = String(ref || '').trim();
  const origin = String(site.settings.origin || '').replace(/\/+$/, '');
  if (origin && s.startsWith(`${origin}/`)) s = s.slice(origin.length);
  const bare = trimSlashes(s);
  const prefix = trimSlashes(site.articlesPath);
  const slug = bare.startsWith(`${prefix}/`) ? bare.slice(prefix.length + 1) : bare;
  return site.posts.find((p) => p.slug === slug) || null;
}

export function mustFindPage(site, ref) {
  const found = findPage(site, ref);
  if (found) return found;
  const post = normalPath(ref).startsWith(site.articlesPath) ? findPost(site, ref) : null;
  if (post) throw new InputError(`${normalPath(ref)} is a post, not a page. Use get_post and save_post with the slug "${post.slug}".`);
  throw new InputError(`There is no page at ${normalPath(ref)}. The pages are: / (home), ${site.pages.map((p) => p.path).join(', ')}.`);
}

export function mustFindPost(site, ref) {
  const post = findPost(site, ref);
  if (post) return post;
  throw new InputError(`There is no post "${ref}". The posts are: ${site.posts.map((p) => p.slug).join(', ') || '(none yet)'}.`);
}

// Every address the site answers at, for "is this link going somewhere?".
export function knownPaths(site) {
  const out = new Set(['/', site.articlesPath, ...site.pages.map((p) => p.path), ...site.posts.map((p) => p.path), ...site.settings.topics.map((t) => `${site.articlesPath}topics/${t.slug}/`)]);
  return out;
}

// The image files an assistant may name: one entry per picture, with its
// smaller copies folded in (photo-640w.jpg and photo-1280w.jpg are "photo.jpg").
export function libraryImages(site) {
  const groups = new Map();
  for (const f of site.assets) {
    if (!/\.(png|jpe?g|webp|gif|avif|svg)$/i.test(f)) continue;
    const m = /^(.*)-(\d+)w(\.[A-Za-z0-9]+)$/.exec(f);
    const name = m ? `${m[1]}${m[3]}` : f;
    if (!groups.has(name)) groups.set(name, { name, files: [] });
    groups.get(name).files.push(f);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const sameImage = (a, b) => {
  const norm = (s) => String(s || '').replace(/^\/?(assets\/)?/, '').replace(/-\d+w(\.[A-Za-z0-9]+)$/, '$1');
  return norm(a) === norm(b);
};
