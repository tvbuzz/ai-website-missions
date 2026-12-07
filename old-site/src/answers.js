// Where the answers to a buyer's questions sit on a site, read without asking any assistant.
//
// The questions are the assistant test's own (check/assistant/questions/sample.json), so that
// this offline reading and a paid run of that test ask the same things. The answers looked for
// are the facts drafted from the old site (facts.json): each is unconfirmed, and said so. For
// each question and each site, the answer is placed:
//
//   front   on the home page, or in the file the site writes for AI assistants (/llms.txt):
//           what an assistant reads first;
//   deeper  only on some other page of the site;
//   none    on no page that was read;
//   unknown no fact was drafted to look for (the old site does not say it, or it is the
//           client's to say, such as who the business is for).
//
// A page is read as an assistant's web fetch hands it over: its title, its description and its
// words, with the addresses of its email and telephone links. Structured data in a script is not
// counted, since a fetch that turns a page into text drops it. Both sites are read by the same
// reader (src/html.js), so a difference comes from the sites and not from the reading.
//
// This places facts. It says nothing about what an assistant would answer: that is the paid
// assistant test, which asks a real one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPage, squash } from './html.js';
import { oldKind } from './map.js';
import { datesOf } from './carry.js';

// The questions no site is meant to answer (a guarantee, financing, opening hours): only a real
// assistant can show that it makes nothing up there. The file's own on_site marks are the sample
// site's, not every site's, so they are not read here.
const NOT_ASKED = (q) => /^not-/.test(q.id);

const QUESTIONS_FILE = fileURLToPath(new URL('../../check/assistant/questions/sample.json', import.meta.url));

// Which drafted facts answer which question. A question with no entry has no fact the old site
// can give (who it is for, what sets it apart) or is one the site is not meant to answer.
const FROM_FACTS = {
  what: { pointers: ['/company/one_liner', '/company/description'] },
  where: { pointers: ['/company/based_in'] },
  start: { pointers: ['/buying/first_steps'] },
  contact: { pointers: ['/buying/contact/email', '/buying/contact/phone'] },
  pricing: { pointers: ['/buying/pricing/line'] },
  'proof-result': { pointers: ['/proof/-'], proof: ['statistic'] },
  'proof-clients': { pointers: ['/proof/-'], proof: ['client_name', 'client'] },
  people: { pointers: ['/company/person'] },
  newest: { newest: true },
  timing: { pointers: ['/buying/first_steps'], timed: true },
};

// Small letters, and every run of what is neither a letter nor a digit made one space.
export const norm = (s) => squash(String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' '));

// The text a fetch would hand an assistant, from a page as the reader keeps it.
export function pageText(rec) {
  const links = (rec.links || []).filter((l) => /^(mailto|tel):/i.test(l.href || '')).map((l) => l.href);
  return [rec.title, rec.description, ...(rec.blocks || []).map((b) => b.text), ...links].filter(Boolean).join('\n');
}

// One page of a built site, read as the old site's pages were read (same reader, same caps).
export function readBuiltPage(file, url) {
  const p = readPage(fs.readFileSync(file, 'utf8'), url);
  return { title: p.title, description: p.description, blocks: p.blocks.slice(0, 1500).map((b) => ({ ...b, text: b.text.slice(0, 2000) })), links: p.links };
}

// What to look for in a page's text: a short exact phrase, after both are normalised.
function needlesOf(pointer, value) {
  if (value == null || value === true || value === false) return [];
  if (pointer === '/buying/contact/phone') {
    const d = String(value).replace(/\D/g, '').slice(-10);
    return d.length >= 7 ? [{ re: new RegExp(d.split('').join('[\\s().-]?')) , show: String(value) }] : [];
  }
  if (pointer === '/buying/contact/email') return [{ phrase: String(value).toLowerCase(), raw: true, show: String(value) }];
  if (pointer === '/company/person') return value.name ? [{ phrase: norm(value.name), show: value.name }] : [];
  if (pointer === '/buying/first_steps') return [];
  const text = typeof value === 'string' ? value : value.text || value.name || '';
  const words = norm(text).split(' ').filter(Boolean);
  if (!words.length) return [];
  return [{ phrase: words.slice(0, 10).join(' '), show: text }];
}

const found = (needle, text, normed) => (needle.re ? needle.re.test(normed) : needle.raw ? text.toLowerCase().includes(needle.phrase) : (` ${normed} `).includes(` ${needle.phrase} `));

// The facts that answer one question, as needles, each with the fact it came from.
function factsFor(q, facts, newest) {
  const how = FROM_FACTS[q.id];
  if (!how) return [];
  if (how.newest) return newest ? [{ pointer: 'newest article', value: newest.title, from: newest.path, needles: [{ phrase: norm(newest.title), show: newest.title }] }] : [];
  const out = [];
  for (const f of facts.facts) {
    if (!how.pointers.includes(f.pointer)) continue;
    if (how.proof && !how.proof.includes(f.value?.type)) continue;
    if (f.pointer === '/buying/first_steps') {
      // Steps: each step's words; for timing, only the steps that say how long they take.
      for (const s of [].concat(f.value || [])) {
        if (how.timed && !s.takes) continue;
        const t = how.timed ? s.takes : s.text || s.step || '';
        const words = norm(t).split(' ').filter(Boolean);
        if (words.length) out.push({ pointer: f.pointer, value: t, from: f.from?.url, needles: [{ phrase: words.slice(0, 10).join(' '), show: t }] });
      }
      continue;
    }
    const needles = needlesOf(f.pointer, f.value);
    if (needles.length) out.push({ pointer: f.pointer, value: needles[0].show, from: f.from?.url, needles });
  }
  return out;
}

// The newest dated article the old site had, by the date its page or sitemap gives.
export function newestArticle(crawl) {
  let best = null;
  for (const a of crawl.addresses) {
    if (a.status !== 200 || !a.blocks || a.noindex || oldKind(a) !== 'article') continue;
    const { published } = datesOf(a, a.lastmod);
    const title = squash((a.headings || []).find((h) => h.level === 1)?.text || String(a.title || '').split(/\s+[|–—·-]\s+/)[0]);
    if (!published || !title) continue;
    if (!best || published > best.published) best = { path: a.path, title, published };
  }
  return best;
}

// Places each question's answer on one site. `front` and `pages` are { path, text } lists: the
// pages read first (home, llms.txt), and every page read.
function placeOn(items, { front, pages }) {
  const frontN = front.map((p) => ({ ...p, normed: norm(p.text) }));
  const pagesN = pages.map((p) => ({ ...p, normed: norm(p.text) }));
  const hits = (list, it) => list.filter((p) => it.needles.some((n) => found(n, p.text, p.normed))).map((p) => p.path);
  const each = items.map((it) => {
    const atFront = hits(frontN, it);
    if (atFront.length) return { place: 'front', where: atFront };
    const anywhere = hits(pagesN, it);
    return anywhere.length ? { place: 'deeper', where: anywhere } : { place: 'none', where: [] };
  });
  const place = ['front', 'deeper', 'none'].find((p) => each.some((e) => e.place === p));
  const where = [...new Set(each.filter((e) => e.place === place).flatMap((e) => e.where))];
  return { place, facts: items.length, factsFound: each.filter((e) => e.place !== 'none').length, where: where.slice(0, 4), pagesWithIt: where.length };
}

// The two sites side by side. `old` and `draft` are each { front, pages } as above.
export function whereAnswersSit({ facts, crawl, old, draft, questionsFile = QUESTIONS_FILE }) {
  const set = JSON.parse(fs.readFileSync(questionsFile, 'utf8'));
  const newest = newestArticle(crawl);
  const rows = [];
  for (const q of set.questions) {
    if (NOT_ASKED(q)) continue;
    const items = factsFor(q, facts, newest);
    const row = { id: q.id, question: q.question, facts: items.map(({ pointer, value, from }) => ({ pointer, value, from, unconfirmed: pointer !== 'newest article' })) };
    if (!items.length) {
      row.old = { place: 'unknown' };
      row.draft = { place: 'unknown' };
      row.why = q.id === 'start' || q.id === 'timing' ? 'the old site gives no steps to look for' : FROM_FACTS[q.id] ? 'nothing of this was drafted from the old site' : 'the old site cannot say this: it is the business\'s to tell';
    } else {
      row.old = placeOn(items, old);
      row.draft = placeOn(items, draft);
    }
    rows.push(row);
  }
  const count = (side, place) => rows.filter((r) => r[side].place === place).length;
  const totals = Object.fromEntries(['old', 'draft'].map((side) => [side, Object.fromEntries(['front', 'deeper', 'none', 'unknown'].map((p) => [p, count(side, p)]))]));
  return { questionsFrom: path.relative(path.resolve(path.dirname(QUESTIONS_FILE), '../../..'), questionsFile), asked: rows.length, leftOut: set.questions.filter(NOT_ASKED).map((q) => q.id), newest, rows, totals };
}

// The old site's pages, as the reading kept them.
export function oldPages(crawl, llmsText) {
  const pages = crawl.addresses.filter((a) => a.status === 200 && a.blocks).map((a) => ({ path: a.path, text: pageText(a) }));
  const homePath = (() => { try { return new URL(crawl.site.home).pathname; } catch { return '/'; } })();
  const home = pages.find((p) => p.path === homePath) || pages.find((p) => p.path === '/');
  const front = [home, llmsText ? { path: '/llms.txt', text: llmsText } : null].filter(Boolean);
  return { front, pages: llmsText ? [...pages, { path: '/llms.txt', text: llmsText }] : pages };
}

// A built site's pages (its public folder), read by the same reader.
export function builtPages(publicDir, origin) {
  const pages = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name), `${rel}${e.name}/`);
      else if (e.name === 'index.html') pages.push({ path: rel, text: pageText(readBuiltPage(path.join(d, e.name), `${origin}${rel}`)) });
    }
  };
  walk(publicDir, '/');
  const llms = fs.existsSync(path.join(publicDir, 'llms.txt')) ? fs.readFileSync(path.join(publicDir, 'llms.txt'), 'utf8') : null;
  const home = pages.find((p) => p.path === '/');
  const front = [home, llms ? { path: '/llms.txt', text: llms } : null].filter(Boolean);
  return { front, pages: llms ? [...pages, { path: '/llms.txt', text: llms }] : pages };
}
